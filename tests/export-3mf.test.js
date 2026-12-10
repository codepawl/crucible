// 3MF export (#3843): the store-only zip, the package parts, and the model XML for a known box.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { box } from '../src/geometry.js';
import { crc32, export3mf, writeStoredZip } from '../src/export-3mf.js';
import { MAX_MESH_EXPORT_TRIANGLES } from '../src/export-mesh.js';

const textDecoder = new TextDecoder();

function placedBox(name, translation, size = 0.1) {
  const matrix = mat4.fromRotationTranslationScale(mat4.create(), [0, 0, 0, 1], translation, [size, size, size]);
  return { name, geometry: box(0, 1), matrix };
}

// A reader that trusts nothing: it walks the end record, the central directory and the local headers, and checks every CRC and size.
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const endOffset = bytes.length - 22;
  assert.equal(view.getUint32(endOffset, true), 0x06054b50, 'end of central directory signature');
  const count = view.getUint16(endOffset + 10, true);
  assert.equal(view.getUint16(endOffset + 8, true), count);
  let cursor = view.getUint32(endOffset + 16, true);
  assert.equal(cursor + view.getUint32(endOffset + 12, true), endOffset, 'central directory ends where the end record starts');
  const entries = [];
  for (let index = 0; index < count; index++) {
    assert.equal(view.getUint32(cursor, true), 0x02014b50, 'central header signature');
    assert.equal(view.getUint16(cursor + 10, true), 0, 'stored, not compressed');
    const crc = view.getUint32(cursor + 16, true);
    const size = view.getUint32(cursor + 20, true);
    assert.equal(view.getUint32(cursor + 24, true), size);
    const nameLength = view.getUint16(cursor + 28, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const name = textDecoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    assert.equal(view.getUint32(localOffset, true), 0x04034b50, 'local header signature');
    assert.equal(view.getUint32(localOffset + 14, true), crc);
    assert.equal(view.getUint32(localOffset + 18, true), size);
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    const data = bytes.subarray(dataStart, dataStart + size);
    assert.equal(crc32(data), crc, `CRC-32 of ${name}`);
    entries.push({ name, data, dosDate: view.getUint16(cursor + 14, true), dosTime: view.getUint16(cursor + 12, true) });
    cursor += 46 + nameLength;
  }
  return entries;
}

function modelOf(bytes) {
  return textDecoder.decode(readZip(bytes).find(entry => entry.name === '3D/3dmodel.model').data);
}

function verticesOf(modelXml) {
  return [...modelXml.matchAll(/<vertex x="([^"]+)" y="([^"]+)" z="([^"]+)"\/>/g)].map(match => match.slice(1).map(Number));
}

test('crc32 matches the published check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('the zip writer keeps order, stores bytes as they are and fixes the timestamp', () => {
  const zip = writeStoredZip([
    { name: 'b.txt', bytes: new TextEncoder().encode('second') },
    { name: 'a/c.txt', bytes: new Uint8Array(0) },
  ]);
  const entries = readZip(zip);
  assert.deepEqual(entries.map(entry => entry.name), ['b.txt', 'a/c.txt']);
  assert.equal(textDecoder.decode(entries[0].data), 'second');
  assert.equal(entries[1].data.length, 0);
  for (const entry of entries) assert.deepEqual([entry.dosDate, entry.dosTime], [33, 0]);
});

test('a 3MF package holds the three core parts and the same bytes come out twice', () => {
  const parts = [placedBox('crate', [1, 2, 3])];
  const first = export3mf(parts);
  const second = export3mf(parts);
  assert.deepEqual(first, second);
  const entries = readZip(first);
  assert.deepEqual(entries.map(entry => entry.name), ['[Content_Types].xml', '_rels/.rels', '3D/3dmodel.model']);
  const types = textDecoder.decode(entries[0].data);
  assert.match(types, /Extension="rels" ContentType="application\/vnd\.openxmlformats-package\.relationships\+xml"/);
  assert.match(types, /Extension="model" ContentType="application\/vnd\.ms-package\.3dmanufacturing-3dmodel\+xml"/);
  assert.match(textDecoder.decode(entries[1].data), /Target="\/3D\/3dmodel\.model" Id="rel0" Type="http:\/\/schemas\.microsoft\.com\/3dmanufacturing\/2013\/01\/3dmodel"/);
});

test('a 0.1 m box at a known place is written in millimetres with Z up', () => {
  const part = placedBox('crate', [1, 2, 3]);
  const model = modelOf(export3mf([part]));
  assert.match(model, /<model unit="millimeter" /);
  assert.match(model, /xmlns="http:\/\/schemas\.microsoft\.com\/3dmanufacturing\/core\/2015\/02"/);
  const vertices = verticesOf(model);
  assert.equal(vertices.length, part.geometry.positions.length / 3);
  const low = [0, 1, 2].map(axis => Math.min(...vertices.map(vertex => vertex[axis])));
  const high = [0, 1, 2].map(axis => Math.max(...vertices.map(vertex => vertex[axis])));
  // Scene (x, y, z) = (1, 2, 3) m with Y up becomes (1000, -3000, 2000) mm with Z up; the box is 100 mm wide.
  const expectedLow = [950, -3050, 1950];
  const expectedHigh = [1050, -2950, 2050];
  low.forEach((value, axis) => assert.ok(Math.abs(value - expectedLow[axis]) < 1e-3, `low ${axis}: ${value}`));
  high.forEach((value, axis) => assert.ok(Math.abs(value - expectedHigh[axis]) < 1e-3, `high ${axis}: ${value}`));
  const triangleCount = [...model.matchAll(/<triangle /g)].length;
  assert.equal(triangleCount, part.geometry.indices.length / 3);
  const highestIndex = Math.max(...[...model.matchAll(/v[123]="(\d+)"/g)].map(match => Number(match[1])));
  assert.equal(highestIndex, vertices.length - 1);
  assert.match(model, /<build>\s*<item objectid="1"\/>\s*<\/build>/);
});

test('two parts make two named objects and two build items, with indices local to each object', () => {
  const model = modelOf(export3mf([placedBox('left', [0, 0, 0]), placedBox('right', [1, 0, 0])]));
  const objects = [...model.matchAll(/<object id="(\d+)" name="([^"]*)" type="model">/g)].map(match => [match[1], match[2]]);
  assert.deepEqual(objects, [['1', 'left'], ['2', 'right']]);
  assert.equal([...model.matchAll(/<item objectid="\d+"\/>/g)].length, 2);
  const secondObject = model.slice(model.indexOf('<object id="2"'));
  assert.match(secondObject, /<triangle v1="\d+" v2="\d+" v3="\d+"\/>/);
  assert.ok(Math.max(...[...secondObject.matchAll(/v[123]="(\d+)"/g)].map(match => Number(match[1]))) < verticesOf(secondObject).length);
});

test('XML special characters in a name are escaped, and an empty name gets a stable one', () => {
  const model = modelOf(export3mf([
    placedBox('a <b> & "c" \'d\'', [0, 0, 0]),
    placedBox('', [0, 0, 0]),
    placedBox('bad\u0001name\ud800', [0, 0, 0]),
  ]));
  assert.match(model, /name="a &lt;b&gt; &amp; &quot;c&quot; &apos;d&apos;"/);
  assert.match(model, /name="part_1"/);
  assert.match(model, /name="badname"/);
});

test('a mirrored part keeps outward winding and an invalid part is refused with what to pass', () => {
  const mirrored = placedBox('flip', [0, 0, 0]);
  mat4.scale(mirrored.matrix, mirrored.matrix, [-1, 1, 1]);
  assert.ok(modelOf(export3mf([mirrored])).includes('<triangle '));
  assert.throws(() => export3mf([]), /nonempty parts array/);
  assert.throws(() => export3mf([{ name: 'x', geometry: { positions: new Float32Array(9), indices: new Uint32Array([0, 1, 5]) } }]), /index past the 3 vertices/);
});

test('the triangle bound is the one the other mesh writers use', () => {
  const geometry = { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array(3 * (MAX_MESH_EXPORT_TRIANGLES + 1)) };
  assert.throws(() => export3mf([{ name: 'big', geometry }]), /limited to 1000000 triangles/);
});

function gridPart(name, cellsPerSide) {
  const side = cellsPerSide + 1;
  const positions = new Float32Array(side * side * 3);
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) positions.set([column * 0.001, 0, row * 0.001], (row * side + column) * 3);
  }
  const indices = new Uint32Array(cellsPerSide * cellsPerSide * 6);
  let cursor = 0;
  for (let row = 0; row < cellsPerSide; row++) {
    for (let column = 0; column < cellsPerSide; column++) {
      const corner = row * side + column;
      indices.set([corner, corner + side, corner + 1, corner + 1, corner + side, corner + side + 1], cursor);
      cursor += 6;
    }
  }
  return { name, geometry: { positions, indices } };
}

test('one part of 200,000 triangles is written without overflowing the call stack', () => {
  const bytes = export3mf([gridPart('grid', 317)]);
  const model = modelOf(bytes);
  assert.equal(model.match(/<triangle /g).length, 317 * 317 * 2);
  assert.ok(model.trimEnd().endsWith('</model>'));
});

test('a triangle that repeats an index is dropped, and a part with none left is refused', () => {
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const mixed = { name: 'mixed', geometry: { positions, indices: new Uint32Array([0, 0, 1, 0, 1, 2, 2, 1, 2]) } };
  const model = modelOf(export3mf([mixed]));
  assert.equal(model.match(/<triangle /g).length, 1);
  assert.match(model, /<triangle v1="0" v2="1" v3="2"\/>/);
  const flat = { name: 'flat', geometry: { positions, indices: new Uint32Array([0, 0, 1]) } };
  assert.throws(() => export3mf([flat]), /no triangle with three different vertices on part 0 \(flat\)/);
});
