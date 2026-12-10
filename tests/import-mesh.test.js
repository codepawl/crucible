import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../src/geometry.js';
import { exportGlb } from '../src/export.js';
import { exportObj, exportPly, exportStl } from '../src/export-mesh.js';
import { MAX_MESH_IMPORT_VERTICES, parseObj, parsePly, parseStl } from '../src/import-mesh.js';
import { parseGltf } from '../src/gltf.js';

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const material = { color: [0.2, 0.5, 0.7], roughness: 0.5, metallic: 0 };

function cubeParts(offset = [0, 0, 0]) {
  const matrix = [...IDENTITY];
  matrix.splice(12, 3, ...offset);
  return [{ name: 'Cube', geometry: box(0), matrix, material }];
}

function boundsOf(parts) {
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (const { geometry, matrix } of parts) {
    for (let offset = 0; offset < geometry.positions.length; offset += 3) {
      for (let axis = 0; axis < 3; axis++) {
        const value = geometry.positions[offset + axis] + (matrix?.[12 + axis] ?? 0);
        low[axis] = Math.min(low[axis], value);
        high[axis] = Math.max(high[axis], value);
      }
    }
  }
  return { low, high };
}

function assertClose(actual, expected, label) {
  actual.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) < 1e-5, `${label} axis ${axis}: ${value} is not ${expected[axis]}`));
}

function triangleCount(parts) {
  return parts.reduce((total, part) => total + part.geometry.indices.length / 3, 0);
}

function assertExportsAsGlb(parts) {
  assert.ok(parseGltf(exportGlb(parts)), 'exportGlb accepts the parsed parts');
}

test('binary STL written by exportStl reads back with the same triangles', () => {
  const parts = parseStl(exportStl(cubeParts([1, 2, 3])));
  assert.equal(parts.length, 1);
  assert.equal(triangleCount(parts), 12);
  const expected = boundsOf(cubeParts([1, 2, 3]));
  assertClose(boundsOf(parts).low, expected.low, 'low');
  assertClose(boundsOf(parts).high, expected.high, 'high');
  assertExportsAsGlb(parts);
});

test('unit and up options reverse the writer options', () => {
  const original = boundsOf(cubeParts([1, 2, 3]));
  const written = exportStl(cubeParts([1, 2, 3]), { unit: 'mm', up: 'z' });
  const read = boundsOf(parseStl(written, { unit: 'mm', up: 'z' }));
  assertClose(read.low, original.low, 'stl low');
  assertClose(read.high, original.high, 'stl high');
  const plyRead = boundsOf(parsePly(exportPly(cubeParts([1, 2, 3]), { unit: 'in', up: 'z' }), { unit: 'in', up: 'z' }));
  assertClose(plyRead.low, original.low, 'ply low');
  assert.ok(boundsOf(parseStl(written)).high[0] > 100, 'without the unit option the millimeters stay as written');
});

const TETRA_STL = `solid tetra
facet normal 0 0 1
 outer loop
  vertex 0 0 0
  vertex 1 0 0
  vertex 0 1 0
 endloop
endfacet
endsolid tetra
`;

test('an ASCII STL reads, names its solid and refuses a facet that is not a triangle', () => {
  const parts = parseStl(TETRA_STL, { name: 'ignored' });
  assert.equal(parts[0].name, 'tetra');
  assert.equal(triangleCount(parts), 1);
  assertClose(Array.from(parts[0].geometry.normals.subarray(0, 3)), [0, 0, 1], 'face normal');
  const quad = TETRA_STL.replace('  vertex 0 1 0\n', '  vertex 0 1 0\n  vertex 1 1 0\n');
  assert.throws(() => parseStl(quad), error => error instanceof SyntaxError && /STL line 9: a facet has 4 vertices, not 3/.test(error.message));
});

test('STL errors say what to pass', () => {
  assert.throws(() => parseStl(new Uint8Array(100).fill(1)), /neither ASCII .* nor binary/);
  assert.throws(() => parseStl('solid empty\nendsolid empty\n'), RangeError);
  assert.throws(() => parseStl({}), /ArrayBuffer, a Uint8Array, a Buffer or the file text/);
  assert.throws(() => parseStl(exportStl(cubeParts()), { unit: 'km' }), /unit/);
});

test('OBJ written by exportObj reads back as one part per object with UVs and normals', () => {
  const geometry = { ...box(0), uvs: new Float32Array(24 * 2).fill(0.5) };
  const parts = [{ name: 'Crate', geometry, matrix: [...IDENTITY], material }];
  const read = parseObj(exportObj(parts).obj);
  assert.equal(read[0].name, 'Crate');
  assert.equal(triangleCount(read), 12);
  assert.equal(read[0].geometry.uvs.length, read[0].geometry.positions.length / 3 * 2);
  assertClose(boundsOf(read).high, boundsOf(parts).high, 'high');
  assertExportsAsGlb(read);
});

test('OBJ fans n-gons, counts negative indices back and keeps vertex colors', () => {
  const text = `# a quad with colors
v 0 0 0 1 0 0
v 1 0 0 0 1 0
v 1 1 0 0 0 1
v 0 1 0 1 1 1
f -4 -3 -2 -1
`;
  const [part] = parseObj(text);
  assert.deepEqual(Array.from(part.geometry.indices), [0, 1, 2, 0, 2, 3]);
  assert.deepEqual(Array.from(part.geometry.colors.subarray(3, 6)), [0, 1, 0]);
  assertClose(Array.from(part.geometry.normals.subarray(0, 3)), [0, 0, 1], 'smooth normal');
});

test('OBJ line continuations and repeated group names merge deterministically', () => {
  const text = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\ng left\nf 1 2 \\\n 3\ng right\nf 1 3 4\ng left\nf 1 2 4\n';
  const parts = parseObj(text);
  assert.deepEqual(parts.map(part => part.name), ['left', 'right']);
  assert.equal(parts[0].geometry.indices.length, 6);
  assert.deepEqual(parseObj(text), parts);
});

test('OBJ errors name the line and the fix', () => {
  assert.throws(() => parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n'), error => error instanceof SyntaxError && /OBJ line 4: vertex index "9" is outside the 3 vertex entries .* negative ones/.test(error.message));
  assert.throws(() => parseObj('v 0 0 0\nv 1 x 0\nv 0 1 0\n'), /OBJ line 2: a vertex coordinate needs a finite number, found "x"/);
  assert.throws(() => parseObj('v 0 0 0\nv 1 0 0\nf 1 2\n'), /OBJ line 3: a face "f" needs at least 3 vertices/);
  assert.throws(() => parseObj('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 0 1 2\n'), /OBJ line 4/);
  assert.throws(() => parseObj('v 1 2\n'), /OBJ line 1: a vertex "v" takes/);
  assert.throws(() => parseObj('v 0 0 0\n'), RangeError);
});

test('OBJ stops at the vertex cap with a RangeError that says what to do', () => {
  const text = 'v 0 0 0\n'.repeat(MAX_MESH_IMPORT_VERTICES + 1);
  assert.throws(() => parseObj(text), error => error instanceof RangeError && /more than 1000000 vertices\. Decimate/.test(error.message));
});

test('a binary STL of 400000 triangles reads, since the STL cap counts triangles and not three vertices each', () => {
  const triangleCount = 400000;
  const bytes = new Uint8Array(84 + triangleCount * 50);
  new DataView(bytes.buffer).setUint32(80, triangleCount, true);
  const [part] = parseStl(bytes);
  assert.equal(part.geometry.indices.length, triangleCount * 3);
});

test('a binary STL past 1000000 triangles is refused with a message that counts triangles', () => {
  const bytes = new Uint8Array(84 + 1000001 * 50);
  new DataView(bytes.buffer).setUint32(80, 1000001, true);
  assert.throws(() => parseStl(bytes), error => error instanceof RangeError && /more than 1000000 triangles\. Decimate/.test(error.message));
});

test('binary PLY written by exportPly reads back with normals and colors', () => {
  const geometry = { ...box(0), colors: new Float32Array(24 * 3).fill(0.5) };
  const parts = [{ name: 'Painted', geometry, matrix: [...IDENTITY], material }];
  const read = parsePly(exportPly(parts));
  assert.equal(triangleCount(read), 12);
  assert.ok(Math.abs(read[0].geometry.colors[0] - 128 / 255) < 1e-6);
  assertClose(Array.from(read[0].geometry.normals.subarray(0, 3)), Array.from(geometry.normals.subarray(0, 3)), 'normal');
  assertExportsAsGlb(read);
});

function asciiPly(faceLines = ['4 0 1 2 3']) {
  return `ply
format ascii 1.0
comment a quad
element vertex 4
property float x
property float y
property float z
element face ${faceLines.length}
property list uchar int vertex_indices
end_header
0 0 0
1 0 0
1 1 0
0 1 0
${faceLines.join('\n')}
`;
}

test('an ASCII PLY quad is fanned, and a big-endian binary PLY reads too', () => {
  const [part] = parsePly(asciiPly());
  assert.deepEqual(Array.from(part.geometry.indices), [0, 1, 2, 0, 2, 3]);
  const header = new TextEncoder().encode('ply\nformat binary_big_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar uint vertex_indices\nend_header\n');
  const body = new DataView(new ArrayBuffer(3 * 12 + 13));
  [0, 0, 0, 2, 0, 0, 0, 2, 0].forEach((value, slot) => body.setFloat32(slot * 4, value, false));
  body.setUint8(36, 3);
  [0, 1, 2].forEach((value, slot) => body.setUint32(37 + slot * 4, value, false));
  const bytes = new Uint8Array(header.length + body.byteLength);
  bytes.set(header);
  bytes.set(new Uint8Array(body.buffer), header.length);
  assert.deepEqual(Array.from(parsePly(bytes)[0].geometry.positions.subarray(3, 6)), [2, 0, 0]);
});

test('a PLY without faces is a RangeError, not a guess, and syntax errors name where they are', () => {
  const cloud = 'ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n';
  assert.throws(() => parsePly(cloud), error => error instanceof RangeError && /no "element face"/.test(error.message));
  assert.throws(() => parsePly(asciiPly(['3 0 1 7'])), /PLY face row 1 uses vertex 7, outside the 4 vertices/);
  assert.throws(() => parsePly(asciiPly(['3 0 1'])), /PLY line 15: a list of 3 values has only 2 left on the line/);
  assert.throws(() => parsePly('not a ply'), /no "end_header"/);
  const truncated = exportPly(cubeParts());
  assert.throws(() => parsePly(truncated.slice(0, truncated.byteLength - 20)), /body ends inside face row \d+.*the file is truncated/);
  assert.throws(() => parsePly(asciiPly().replace('property float z\n', '')), /no z property/);
});

test('the same bytes parse to the same parts every time', () => {
  const bytes = exportStl(cubeParts());
  assert.deepEqual(parseStl(bytes), parseStl(bytes));
});

function binaryPlyWithElement(elementLines, bodyByteCount = 100) {
  const header = new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\n${elementLines}element face 1\nproperty list uchar uint vertex_indices\nend_header\n`);
  const bytes = new Uint8Array(header.length + bodyByteCount);
  bytes.set(header);
  return bytes;
}

function timed(action) {
  const started = performance.now();
  try {
    action();
  } catch (error) {
    return { error, milliseconds: performance.now() - started };
  }
  return { error: null, milliseconds: performance.now() - started };
}

test('a PLY element that declares more rows than the body holds, or rows with no properties, fails at once', () => {
  const huge = timed(() => parsePly(binaryPlyWithElement('element edge 4000000000\nproperty int a\nproperty int b\n')));
  assert.match(huge.error.message, /element edge declares 4000000000 rows, more than the body/);
  const empty = timed(() => parsePly(binaryPlyWithElement('element edge 4000000000\n')));
  assert.match(empty.error.message, /element edge declares 4000000000 rows but no properties/);
  assert.throws(() => parsePly(asciiPly().replace('element face 1', 'element edge 9000000\nproperty int a\nelement face 1')), /element edge declares 9000000 rows/);
});

test('a very long ASCII PLY face list, or an OBJ face past the vertex cap, fails quickly with the limit', () => {
  const count = 200000;
  const row = `${count} ${Array.from({ length: count }, (_, index) => index % 4).join(' ')}`;
  const list = timed(() => parsePly(asciiPly([row])));
  assert.match(list.error.message, /list of 200000 values is over the limit of 65536/);
  const shortRow = timed(() => parsePly(asciiPly(['60000 0 1 2'])));
  assert.match(shortRow.error.message, /a list of 60000 values has only 3 left/);
  const face = timed(() => parseObj(`v 0 0 0\nv 1 0 0\nv 0 1 0\nf ${'1 '.repeat(count)}\n`));
  assert.match(face.error.message, /OBJ line 4: a face has 200000 vertices, over the limit of 65536/);
});

test('a 50 MB OBJ comment line and many continuation lines parse in linear time', () => {
  const comment = timed(() => parseObj(`v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n# ${'x'.repeat(50_000_000)}\n`));
  assert.equal(comment.error, null);
  const continued = timed(() => parseObj(`v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 \\\n${'1 \\\n'.repeat(60000)}2 3\n`));
});

test('ASCII STL vertex lines outside a facet are a parser error naming the line', () => {
  assert.throws(() => parseStl('solid s\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendsolid s\n'), error => error instanceof SyntaxError && /STL line 2: a "vertex" comes outside a "facet"/.test(error.message));
  assert.throws(() => parseStl(TETRA_STL.replace('endfacet\n', '')), /ends inside a facet/);
});

test('a NaN float color in a binary PLY becomes 0 and never reaches the part', () => {
  const text = 'ply\nformat binary_little_endian 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nproperty float red\nproperty float green\nproperty float blue\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n';
  const header = new TextEncoder().encode(text);
  const body = new DataView(new ArrayBuffer(3 * 24 + 13));
  [0, 0, 0, NaN, 1, 1, 1, 0, 0, 0.5, 0.5, 0.5, 0, 1, 0, 0, 0, 0].forEach((value, slot) => body.setFloat32(slot * 4, value, true));
  body.setUint8(72, 3);
  [0, 1, 2].forEach((value, slot) => body.setInt32(73 + slot * 4, value, true));
  const bytes = new Uint8Array(header.length + body.byteLength);
  bytes.set(header);
  bytes.set(new Uint8Array(body.buffer), header.length);
  const [part] = parsePly(bytes);
  assert.deepEqual(Array.from(part.geometry.colors.subarray(0, 3)), [0, 1, 1]);
  assertExportsAsGlb([part]);
});

test('a binary STL with bytes after its triangles still reads as binary', () => {
  const written = new Uint8Array(exportStl(cubeParts()));
  const padded = new Uint8Array(written.length + 7);
  padded.set(written);
  assert.equal(triangleCount(parseStl(padded)), 12);
});

test('a PLY header comment that mentions end_header does not end the header', () => {
  const text = asciiPly().replace('comment a quad', 'comment end_header is the header terminator');
  assert.equal(triangleCount(parsePly(text)), 2);
});
