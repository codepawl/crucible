import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { text } from '../src/text-geometry.js';

const WORD_WITH_HOLES = 'Roe8';
const DEPTH = 0.3;
const BEVEL = { depth: 0.02, segments: 3 };
const RADIUS = 3;

function meshHash(mesh) {
  const hash = createHash('sha256');
  for (const key of ['positions', 'normals', 'uvs', 'indices']) hash.update(Buffer.from(mesh[key].buffer, mesh[key].byteOffset, mesh[key].byteLength));
  return hash.digest('hex');
}

function boundsOf(mesh) {
  const bounds = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (let index = 0; index < mesh.positions.length; index += 3) {
    for (let axis = 0; axis < 3; axis++) {
      bounds[axis * 2] = Math.min(bounds[axis * 2], mesh.positions[index + axis]);
      bounds[axis * 2 + 1] = Math.max(bounds[axis * 2 + 1], mesh.positions[index + axis]);
    }
  }
  return bounds;
}

function vertexKey(mesh, index) {
  return [0, 1, 2].map(axis => mesh.positions[index * 3 + axis].toFixed(5)).join(',');
}

// Welds vertices by position, then counts how many faces use each edge and whether neighbours walk it in opposite directions.
function edgeReport(mesh) {
  const edges = new Map();
  for (let corner = 0; corner < mesh.indices.length; corner += 3) {
    for (let side = 0; side < 3; side++) {
      const from = vertexKey(mesh, mesh.indices[corner + side]);
      const to = vertexKey(mesh, mesh.indices[corner + (side + 1) % 3]);
      if (from === to) continue;
      const key = from < to ? `${from}|${to}` : `${to}|${from}`;
      const entry = edges.get(key) ?? { faces: 0, direction: 0 };
      entry.faces += 1;
      entry.direction += from < to ? 1 : -1;
      edges.set(key, entry);
    }
  }
  const values = [...edges.values()];
  return { notShared: values.filter(entry => entry.faces !== 2).length, sameWay: values.filter(entry => entry.faces === 2 && entry.direction !== 0).length };
}

function volumeOf(mesh) {
  let volume = 0;
  for (let corner = 0; corner < mesh.indices.length; corner += 3) {
    const [first, second, third] = [0, 1, 2].map(side => [0, 1, 2].map(axis => mesh.positions[mesh.indices[corner + side] * 3 + axis]));
    volume += (first[0] * (second[1] * third[2] - second[2] * third[1]) - first[1] * (second[0] * third[2] - second[2] * third[0]) + first[2] * (second[0] * third[1] - second[1] * third[0])) / 6;
  }
  return volume;
}

function circle(count = 360, closed = true) {
  const points = Array.from({ length: count + (closed ? 0 : 1) }, (_, index) => {
    const angle = index / count * 2 * Math.PI;
    return [Math.cos(angle) * RADIUS, Math.sin(angle) * RADIUS, 0];
  });
  return { points, closed };
}

test('text without bevel or curve keeps the bytes it had on main', () => {
  assert.equal(meshHash(text('Roe&8 Ag', { depth: DEPTH, size: 1.5 })), 'b6ff02ad9f08a4c95500db30f055afe40dc7db372ca5ab4a93b1bd798c28d69c');
});

test('bevelled text is a closed, outward-wound surface even with holes in the letters', () => {
  const report = edgeReport(text(WORD_WITH_HOLES, { depth: DEPTH, bevel: BEVEL }));
  assert.equal(report.notShared, 0);
  assert.equal(report.sameWay, 0);
});

test('bevel keeps the bounding box and takes a little volume', () => {
  const plain = text(WORD_WITH_HOLES, { depth: DEPTH });
  const bevelled = text(WORD_WITH_HOLES, { depth: DEPTH, bevel: BEVEL });
  boundsOf(plain).forEach((value, index) => assert.ok(Math.abs(value - boundsOf(bevelled)[index]) < 1e-4, `bounds[${index}]`));
  const plainVolume = volumeOf(plain);
  const bevelledVolume = volumeOf(bevelled);
  assert.ok(plainVolume > 0 && bevelledVolume > 0, 'both are outward wound');
  assert.ok(bevelledVolume < plainVolume && bevelledVolume > plainVolume * 0.9, `${bevelledVolume} vs ${plainVolume}`);
});

test('more bevel segments add faces and keep the bounds', () => {
  const three = text('o', { depth: DEPTH, bevel: BEVEL });
  const six = text('o', { depth: DEPTH, bevel: { depth: BEVEL.depth, segments: 6 } });
  assert.ok(six.indices.length > three.indices.length);
  assert.ok(Math.abs(boundsOf(six)[5] - boundsOf(three)[5]) < 1e-6);
});

test('a bevel too deep for a thin stroke is halved and reported', () => {
  const mesh = text('e', { depth: 1, bevel: 0.2 });
  assert.equal(mesh.bevel.clamped, true);
  assert.ok(mesh.bevel.appliedDepth < 0.2);
  assert.equal(edgeReport(mesh).notShared, 0);
});

test('bevel options name what to pass', () => {
  assert.throws(() => text('A', { depth: 0.2, bevel: 0.1 }), /bevel\.depth must be a number above 0 and below half the text depth \(0\.1\)/);
  assert.throws(() => text('A', { bevel: { depth: 0.01, segments: 9 } }), /bevel\.segments must be an integer from 1 to 8, got 9/);
  assert.throws(() => text('A', { bevel: { depth: 0.01, size: 2 } }), /Unknown bevel field: size\. Use depth and segments/);
  assert.throws(() => text('A', { bevel: 'big' }), /bevel must be a depth such as 0\.02/);
  assert.equal(text('A', { bevel: 0 }).bevel, undefined);
});

test('glyphs on a circle sit on it at their arc lengths and face along the tangent', () => {
  const size = 0.5;
  const mesh = text('Hello', { size, curve: circle() });
  const { glyphs, curveLength } = mesh.layout;
  assert.ok(Math.abs(curveLength - 2 * Math.PI * RADIUS) < 0.01);
  assert.equal(glyphs.length, 5);
  glyphs.forEach(glyph => {
    assert.ok(Math.abs(Math.hypot(glyph.position[0], glyph.position[1]) - RADIUS) < 1e-3);
    const polar = Math.atan2(glyph.position[1], glyph.position[0]);
    assert.ok(Math.abs(polar - glyph.arcLength / RADIUS) < 1e-3, 'at the expected arc length');
    assert.ok(Math.abs(glyph.angle - (polar + Math.PI / 2)) < 1e-3, 'turned to the tangent');
  });
  assert.ok(Math.abs(glyphs[0].arcLength - 0) < size, 'starts at the curve start');
});

test('letters stand on the left of the direction of travel and are never mirrored', () => {
  const mesh = text('I', { size: 1, curve: { points: [[0, 0, 0], [10, 0, 0]] }, align: 'left' });
  const [minimumX, , minimumY, maximumY] = boundsOf(mesh);
  assert.ok(minimumX >= -1e-6);
  assert.ok(minimumY > -0.01 && maximumY > 0.7, 'the capital rises above the line');
  assert.equal(edgeReport(mesh).sameWay, 0);
  assert.ok(volumeOf(mesh) > 0, 'not inside out');
});

test('centre justify is symmetric about the middle of the curve', () => {
  const line = { points: [[-5, 0, 0], [5, 0, 0]] };
  const { glyphs } = text('ABA', { size: 1, curve: line, align: 'center' }).layout;
  assert.ok(Math.abs(glyphs[0].position[0] + glyphs[2].position[0]) < 1e-5);
  assert.ok(Math.abs(glyphs[1].position[0]) < 1e-5);
  const right = text('AB', { size: 1, curve: line, align: 'right' }).layout;
  assert.ok(right.glyphs[1].position[0] < 5 && right.glyphs[1].position[0] > 3.5);
});

test('justify spreads the words over the whole curve', () => {
  const line = { points: [[0, 0, 0], [5, 0, 0]] };
  const { glyphs, rows } = text('ab cd', { size: 1, curve: line, align: 'justify' }).layout;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].justified, true);
  assert.ok(Math.abs(rows[0].width - 5) < 1e-6);
  assert.equal(glyphs.length, 5);
});

test('justify on a curve stretches spaces by at most the word spacing limit', () => {
  const rows = text('ab cd', { size: 1, curve: { points: [[0, 0, 0], [40, 0, 0]] }, align: 'justify' }).layout.rows;
  assert.ok(rows[0].width < 40, 'the stretch stops at 4 em per space');
});

test('letter spacing widens the placement along the curve', () => {
  const line = { points: [[0, 0, 0], [20, 0, 0]] };
  const tight = text('AAA', { curve: line }).layout.glyphs;
  const loose = text('AAA', { curve: line, letterSpacing: 0.5 }).layout.glyphs;
  assert.ok(Math.abs((loose[1].arcLength - loose[0].arcLength) - (tight[1].arcLength - tight[0].arcLength) - 0.5) < 1e-6);
});

test('text longer than the curve is refused or truncated by option, with a message', () => {
  const short = { points: [[0, 0, 0], [3, 0, 0]] };
  assert.throws(() => text('Hello world', { curve: short }), /The text is [\d.]+ long but the curve is 3\.0000\. Shorten the text, lower size or letterSpacing, lengthen the curve, or pass curveOverflow: "truncate"/);
  const truncated = text('Hello world', { curve: short, curveOverflow: 'truncate' });
  assert.ok(truncated.layout.truncated.length < 'Hello world'.length);
  assert.ok('Hello world'.startsWith(truncated.layout.truncated));
  assert.ok(truncated.layout.glyphs.every(glyph => glyph.arcLength <= 3));
  assert.throws(() => text('Hello', { curve: short, curveOverflow: 'cut' }), /curveOverflow must be one of error, truncate, got "cut"/);
});

test('curve options name what to pass', () => {
  assert.throws(() => text('A', { curve: { points: [[0, 0]] } }), /curve\.points needs 2 to 1024 points, got 1/);
  assert.throws(() => text('A', { curve: { points: [[0, 0], [1, 'x']] } }), /curve\.points\[1\] must be \[x, y\] or \[x, y, z\] with finite numbers/);
  assert.throws(() => text('A', { curve: { points: [[1, 1], [1, 1]] } }), /curve has no length/);
  assert.throws(() => text('A', { curve: 5 }), /curve must be \{ "points"/);
  assert.throws(() => text('A\nB', { curve: circle() }), /Text on a curve is one line/);
  assert.throws(() => text('A', { curve: circle(), boxWidth: 2 }), /boxWidth cannot be combined with curve/);
});

function printableCharacters() {
  const characters = [];
  for (let code = 33; code < 127; code++) characters.push(String.fromCharCode(code));
  return [...characters, 'ü'];
}

test('every printable ASCII glyph and ü bevels at 0.02, 0.05 and 0.08 into a closed solid inside the plain box', () => {
  const slack = 0.003;
  for (const character of printableCharacters()) {
    const plain = text(character, { depth: 0.3 });
    const plainBounds = boundsOf(plain);
    const plainVolume = volumeOf(plain);
    for (const depth of [0.02, 0.05, 0.08]) {
      const label = `${character} at ${depth}`;
      const bevelled = text(character, { depth: 0.3, bevel: depth });
      const report = edgeReport(bevelled);
      assert.equal(report.notShared, 0, `${label} closed`);
      assert.equal(report.sameWay, 0, `${label} wound`);
      const bounds = boundsOf(bevelled);
      for (let axis = 0; axis < 3; axis++) {
        assert.ok(bounds[axis * 2] >= plainBounds[axis * 2] - slack && bounds[axis * 2 + 1] <= plainBounds[axis * 2 + 1] + slack, `${label} inside the plain box on axis ${axis}`);
      }
      assert.ok(volumeOf(bevelled) < plainVolume, `${label} smaller than plain`);
    }
  }
});

test('every letter of a text shares one rim depth, the largest all of them can take', () => {
  const mesh = text('case rain', { depth: 0.3, bevel: { depth: 0.02, segments: 3 } });
  const alone = ['c', 'a', 's', 'e', 'r', 'i', 'n'].map(character => text(character, { depth: 0.3, bevel: 0.02 }).bevel.appliedDepth);
  assert.equal(mesh.bevel.appliedDepth, Math.min(...alone));
  assert.equal(mesh.bevel.clamped, mesh.bevel.appliedDepth < 0.02);
  const heights = new Set();
  for (let index = 2; index < mesh.positions.length; index += 3) heights.add(mesh.positions[index].toFixed(5));
  assert.ok(heights.size <= 2 * (3 + 1), `${heights.size} distinct heights: one rim profile for every letter`);
});

test('justify on a curve spreads the glyphs from the start to the end of the curve', () => {
  const line = { points: [[0, 0, 0], [5, 0, 0]] };
  const justified = text('ab cd', { size: 1, curve: line, align: 'justify' }).layout.glyphs;
  const flat = text('ab cd', { size: 1, curve: line, align: 'left' }).layout.glyphs;
  assert.ok(justified[4].arcLength > flat[4].arcLength + 0.5, 'the last word moved right');
  assert.ok(Math.abs(justified[0].arcLength - flat[0].arcLength) < 1e-9, 'the first glyph stays at the start');
  const halfLastAdvance = 5 - justified[4].arcLength;
  assert.ok(halfLastAdvance > 0 && halfLastAdvance < 0.5, 'the last glyph ends at the curve end');
});

test('word spacing moves glyphs along a curve', () => {
  const line = { points: [[0, 0, 0], [30, 0, 0]] };
  const tight = text('a b', { curve: line }).layout.glyphs;
  const loose = text('a b', { curve: line, wordSpacing: 2 }).layout.glyphs;
  assert.ok(Math.abs(loose[2].arcLength - tight[2].arcLength - 2) < 1e-6);
});

test('non finite bevel and curveOverflow without curve say what to pass', () => {
  assert.throws(() => text('A', { bevel: Number.NaN }), /got NaN/);
  assert.throws(() => text('A', { bevel: { depth: Infinity } }), /got Infinity/);
  assert.throws(() => text('A', { curveOverflow: 'truncate' }), /curveOverflow needs a curve/);
});

test('text on a curve is deterministic and bevel works on a curve', () => {
  const options = { size: 0.5, depth: DEPTH, bevel: BEVEL, curve: circle() };
  assert.equal(meshHash(text('Hello', options)), meshHash(text('Hello', options)));
  assert.equal(edgeReport(text('Roe', options)).notShared, 0);
});
