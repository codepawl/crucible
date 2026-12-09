import assert from 'node:assert/strict';
import test from 'node:test';
import { mat4 } from 'gl-matrix';
import { box, sphere } from '../src/geometry.js';
import { exportObj, exportPly, exportStl, MAX_MESH_EXPORT_TRIANGLES } from '../src/export-mesh.js';
import { exportGlb } from '../src/export.js';
import { parseGltf } from '../src/gltf.js';

const redMaterial = { color: [0.8, 0.1, 0.1], metallic: 0, roughness: 0.4 };
const glowMaterial = { color: [0.1, 0.2, 0.9], emissiveColor: [1, 0.5, 0], emission: 0.5, metallic: 1, roughness: 0.2 };

function placed(geometry, translation, scale = [1, 1, 1], material = redMaterial) {
  const matrix = mat4.fromRotationTranslationScale(mat4.create(), [0, 0, 0, 1], translation, scale);
  return { name: 'Part one', geometry, matrix, material };
}

function sceneParts() {
  return [placed(box(), [2, 0, 0], [1, 2, 3]), placed(sphere(12, 8), [0, 5, 0], [1, 1, 1], glowMaterial)];
}

function expectedTriangleCount(parts) {
  return parts.reduce((total, part) => total + part.geometry.indices.length / 3, 0);
}

function worldBounds(parts) {
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    const { positions } = part.geometry;
    for (let offset = 0; offset < positions.length; offset += 3) {
      for (let axis = 0; axis < 3; axis++) {
        const value = part.matrix[axis] * positions[offset] + part.matrix[4 + axis] * positions[offset + 1]
          + part.matrix[8 + axis] * positions[offset + 2] + part.matrix[12 + axis];
        minimum[axis] = Math.min(minimum[axis], value);
        maximum[axis] = Math.max(maximum[axis], value);
      }
    }
  }
  return { minimum, maximum };
}

function readStl(buffer) {
  const view = new DataView(buffer);
  const count = view.getUint32(80, true);
  assert.equal(buffer.byteLength, 84 + count * 50);
  const minimum = [Infinity, Infinity, Infinity];
  const maximum = [-Infinity, -Infinity, -Infinity];
  for (let triangle = 0; triangle < count; triangle++) {
    for (let vertex = 0; vertex < 3; vertex++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = view.getFloat32(84 + triangle * 50 + 12 + vertex * 12 + axis * 4, true);
        minimum[axis] = Math.min(minimum[axis], value);
        maximum[axis] = Math.max(maximum[axis], value);
      }
    }
  }
  return { count, minimum, maximum };
}

function readObj(text) {
  const vertices = [];
  let faces = 0;
  for (const line of text.split('\n')) {
    const fields = line.split(' ');
    if (fields[0] === 'v') vertices.push(fields.slice(1).map(Number));
    if (fields[0] === 'f') {
      faces++;
      for (const corner of fields.slice(1)) assert.ok(Number(corner.split('/')[0]) <= vertices.length, 'face uses a vertex written earlier');
    }
  }
  const minimum = [0, 1, 2].map(axis => Math.min(...vertices.map(vertex => vertex[axis])));
  const maximum = [0, 1, 2].map(axis => Math.max(...vertices.map(vertex => vertex[axis])));
  return { faces, minimum, maximum };
}

function assertClose(actual, expected) {
  actual.forEach((value, axis) => assert.ok(Math.abs(value - expected[axis]) < 1e-5, `${actual} vs ${expected}`));
}

test('STL roundtrip keeps the triangle count and world bounds', () => {
  const parts = sceneParts();
  const read = readStl(exportStl(parts));
  const bounds = worldBounds(parts);
  assert.equal(read.count, expectedTriangleCount(parts));
  assertClose(read.minimum, bounds.minimum);
  assertClose(read.maximum, bounds.maximum);
});

test('OBJ roundtrip keeps the triangle count and world bounds, and the MTL names every material', () => {
  const parts = sceneParts();
  const { obj: objText, mtl: mtlText } = exportObj(parts);
  const read = readObj(objText);
  const bounds = worldBounds(parts);
  assert.equal(read.faces, expectedTriangleCount(parts));
  assertClose(read.minimum, bounds.minimum);
  assertClose(read.maximum, bounds.maximum);
  assert.match(objText, /^mtllib model\.mtl$/m);
  assert.equal(objText.match(/^o Part_one$/gm).length, 2);
  assert.match(mtlText, /newmtl material_0\nKd 0\.8 0\.1 0\.1\nPr 0\.4\nPm 0\nd 1/);
  assert.match(mtlText, /newmtl material_1\nKd 0\.1 0\.2 0\.9\nKe 0\.5 0\.25 0\nPr 0\.2\nPm 1/);
  assert.ok(objText.includes('usemtl material_1'));
});

test('exports have the same triangles as the GLB export of the same parts', async () => {
  const parts = sceneParts();
  const asset = await parseGltf(exportGlb(parts));
  const glbTriangles = asset.parts.reduce((total, part) => total + part.geometry.indices.length / 3, 0);
  assert.equal(readStl(exportStl(parts)).count, glbTriangles);
  assert.equal(readObj(exportObj(parts).obj).faces, glbTriangles);
});

test('output bytes are identical for the same input and parts sharing a material share one MTL entry', () => {
  const parts = [placed(box(), [0, 0, 0]), placed(box(), [3, 0, 0])];
  assert.deepEqual(Buffer.from(exportStl(parts)), Buffer.from(exportStl(parts)));
  assert.deepEqual(exportObj(parts), exportObj(parts));
  assert.equal(exportObj(parts).mtl.match(/newmtl/g).length, 1);
});

test('a mirrored part keeps outward winding and OBJ normals follow non-uniform scale', () => {
  const mirrored = placed(box(), [0, 0, 0], [-1, 1, 1]);
  const view = new DataView(exportStl([mirrored]));
  // The first face normal must point away from the box center.
  const normal = [0, 1, 2].map(axis => view.getFloat32(84 + axis * 4, true));
  const corner = [0, 1, 2].map(axis => view.getFloat32(84 + 12 + axis * 4, true));
  assert.ok(normal[0] * corner[0] + normal[1] * corner[1] + normal[2] * corner[2] > 0);
  const stretched = placed({ ...box(), normals: Float32Array.from([...box().normals].map((_, index) => index % 3 === 0 ? 1 : 0)) }, [0, 0, 0], [1, 4, 1]);
  const firstNormal = exportObj([stretched]).obj.split('\n').find(line => line.startsWith('vn ')).split(' ').slice(1).map(Number);
  assertClose(firstNormal, [1, 0, 0]);
});

test('a part without a matrix exports at its own coordinates', () => {
  const geometry = box();
  const read = readStl(exportStl([{ name: 'bare', geometry, material: redMaterial }]));
  assert.equal(read.count, geometry.indices.length / 3);
});

test('invalid input names the field and what to pass', () => {
  const parts = sceneParts();
  assert.throws(() => exportStl([]), /nonempty parts array/);
  assert.throws(() => exportObj('parts'), /nonempty parts array/);
  assert.throws(() => exportStl([{ geometry: { positions: new Float32Array(3) } }]), /geometry\.positions/);
  assert.throws(() => exportStl([{ geometry: { positions: Float32Array.of(0, 0, 0, 1, 0, 0, NaN, 1, 0), indices: Uint32Array.of(0, 1, 2) } }]), /finite positions/);
  assert.throws(() => exportStl([{ geometry: { positions: new Float32Array(9), indices: [0, 1, 2] } }]), /Uint32Array/);
  assert.throws(() => exportStl([{ geometry: { positions: new Float32Array(9), indices: Uint32Array.of(0, 1, 3) } }]), /index past/);
  assert.throws(() => exportStl([{ ...parts[0], matrix: new Float32Array(15) }]), /part\.matrix/);
  for (const mtlFilename of ['model.txt', '../model.mtl', 'a b.mtl', 7]) {
    assert.throws(() => exportObj(parts, { mtlFilename }), /mtlFilename/);
  }
  assert.equal(exportObj(parts, { mtlFilename: 'scene.mtl' }).obj.includes('mtllib scene.mtl'), true);
});

test('OBJ rejects non-finite UVs and normals and names the field', () => {
  const [part] = sceneParts();
  const uvs = new Float32Array(part.geometry.positions.length / 3 * 2);
  uvs[1] = NaN;
  assert.throws(() => exportObj([{ ...part, geometry: { ...part.geometry, uvs } }]), /finite geometry\.uvs/);
  const normals = new Float32Array(part.geometry.positions.length);
  normals[2] = Infinity;
  assert.throws(() => exportObj([{ ...part, geometry: { ...part.geometry, normals } }]), /finite geometry\.normals/);
});

test('OBJ rejects malformed material fields and STL ignores them', () => {
  const [part] = sceneParts();
  const bad = [
    [{ color: [0.5, 0.5] }, /material\.color/],
    [{ color: [0.5, undefined, 0.5] }, /material\.color/],
    [{ emissiveColor: [1, 2, 0] }, /material\.emissiveColor/],
    [{ roughness: NaN }, /material\.roughness/],
    [{ metallic: 2 }, /material\.metallic/],
    [{ emission: -1 }, /material\.emission/],
    [{ alphaMode: 'glass' }, /material\.alphaMode/],
    [{ alphaMode: 'blend', opacity: 1.5 }, /material\.opacity/],
  ];
  for (const [material, message] of bad) {
    assert.throws(() => exportObj([{ ...part, material }]), message);
  }
  assert.doesNotThrow(() => exportStl([{ ...part, material: bad[0][0] }]));
  assert.match(exportObj([{ ...part, material: undefined }]).mtl, /Kd 0\.8 0\.8 0\.8/);
});

test('MTL writes opacity for mask, blend and add materials and keeps them as separate materials', () => {
  const [part] = sceneParts();
  const parts = [
    part,
    { ...part, material: { ...redMaterial, alphaMode: 'blend', opacity: 0.25 } },
    { ...part, material: { ...redMaterial, alphaMode: 'mask', opacity: 0.6 } },
    { ...part, material: { ...redMaterial, alphaMode: 'opaque', opacity: 0.1 } },
  ];
  const blocks = exportObj(parts).mtl.trim().split('\n\n');
  assert.equal(blocks.length, 3);
  assert.match(blocks[0], /\nd 1$/);
  assert.match(blocks[1], /\nd 0\.25$/);
  assert.match(blocks[2], /\nd 0\.6$/);
});

test('the triangle limit is enforced before any output is built', () => {
  const geometry = { positions: new Float32Array(9), indices: new Uint32Array(MAX_MESH_EXPORT_TRIANGLES * 3 + 3) };
  assert.throws(() => exportStl([{ geometry }]), /limited to 1000000 triangles/);
  assert.throws(() => exportObj([{ geometry }]), /limited to 1000000 triangles/);
});

test('OBJ rejects uvs and normals whose length does not match the vertex count', () => {
  const [part] = sceneParts();
  const vertexCount = part.geometry.positions.length / 3;
  const shortUvs = new Float32Array(vertexCount * 2 - 2);
  assert.throws(() => exportObj([{ ...part, geometry: { ...part.geometry, uvs: shortUvs } }]), /geometry\.uvs/);
  const shortNormals = new Float32Array(vertexCount * 3 - 3);
  assert.throws(() => exportObj([{ ...part, geometry: { ...part.geometry, normals: shortNormals } }]), /geometry\.normals/);
});

test('exports refuse a matrix that pushes a vertex past the number range of the file', () => {
  const triangle = { positions: new Float32Array([0, 0, 0, 100, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) };
  const scaledBy = factor => [{ geometry: triangle, matrix: [factor, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }];
  assert.throws(() => exportStl(scaledBy(1e39)), /STL export moves a vertex past the float32 range/);
  assert.throws(() => exportObj(scaledBy(1e308)), /OBJ export moves a vertex past the finite range/);
  assert.match(exportObj(scaledBy(1e39)).obj, /v 1e\+41 0 0/);
});

const IDENTITY_MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function unitCube() {
  return [{ name: 'cube', geometry: box(), matrix: IDENTITY_MATRIX }];
}

function signedVolume(triangles) {
  let volume = 0;
  for (const [first, second, third] of triangles) {
    const cross = [
      second[1] * third[2] - second[2] * third[1],
      second[2] * third[0] - second[0] * third[2],
      second[0] * third[1] - second[1] * third[0],
    ];
    volume += (first[0] * cross[0] + first[1] * cross[1] + first[2] * cross[2]) / 6;
  }
  return volume;
}

function stlTriangles(buffer) {
  const view = new DataView(buffer);
  const triangles = [];
  for (let triangle = 0; triangle < view.getUint32(80, true); triangle++) {
    triangles.push([0, 1, 2].map(vertex => [0, 1, 2].map(axis => view.getFloat32(84 + triangle * 50 + 12 + vertex * 12 + axis * 4, true))));
  }
  return triangles;
}

function readPly(buffer) {
  const marker = 'end_header\n';
  const headerText = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 600)));
  const headerLength = headerText.indexOf(marker) + marker.length;
  const header = headerText.slice(0, headerLength);
  assert.match(header, /^ply\nformat binary_little_endian 1\.0\n/);
  const vertexCount = Number(header.match(/element vertex (\d+)/)[1]);
  const faceCount = Number(header.match(/element face (\d+)/)[1]);
  const hasNormals = header.includes('property float nx');
  const hasColors = header.includes('property uchar red');
  const vertexSize = 12 + (hasNormals ? 12 : 0) + (hasColors ? 3 : 0);
  const view = new DataView(buffer, headerLength);
  const vertices = [];
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    const base = vertex * vertexSize;
    vertices.push({
      position: [0, 1, 2].map(axis => view.getFloat32(base + axis * 4, true)),
      normal: hasNormals ? [0, 1, 2].map(axis => view.getFloat32(base + 12 + axis * 4, true)) : null,
      color: hasColors ? [0, 1, 2].map(channel => view.getUint8(base + vertexSize - 3 + channel)) : null,
    });
  }
  const faces = [];
  let offset = vertexCount * vertexSize;
  for (let face = 0; face < faceCount; face++) {
    assert.equal(view.getUint8(offset), 3);
    faces.push([0, 1, 2].map(corner => view.getUint32(offset + 1 + corner * 4, true)));
    offset += 13;
  }
  assert.equal(headerLength + offset, buffer.byteLength);
  return { vertices, faces, hasNormals, hasColors };
}

test('a 1 m cube exported in millimeters is 1000 units wide, and every unit scales by its meter size', () => {
  const millimeters = readStl(exportStl(unitCube(), { unit: 'mm' }));
  assertClose(millimeters.maximum.map((value, axis) => value - millimeters.minimum[axis]), [1000, 1000, 1000]);
  const extents = { m: 1, cm: 100, mm: 1000, in: 1 / 0.0254, ft: 1 / 0.3048 };
  for (const [unit, extent] of Object.entries(extents)) {
    const read = readStl(exportStl(unitCube(), { unit }));
    assert.ok(Math.abs(read.maximum[0] - read.minimum[0] - extent) < 1e-3 * extent, unit);
    const objRead = readObj(exportObj(unitCube(), { unit }).obj);
    assert.ok(Math.abs(objRead.maximum[0] - objRead.minimum[0] - extent) < 1e-6 * extent, unit);
  }
});

test('defaults keep the existing bytes: unit m and up y match no options', () => {
  const parts = sceneParts();
  assert.deepEqual(new Uint8Array(exportStl(parts, { unit: 'm', up: 'y' })), new Uint8Array(exportStl(parts)));
  assert.deepEqual(exportObj(parts, { unit: 'm', up: 'y' }), exportObj(parts));
});

test('Z-up turns the model upright without flipping faces: volume stays positive and height moves to Z', () => {
  const parts = [placed(box(), [0, 5, 0], [1, 2, 3])];
  const zUp = exportStl(parts, { up: 'z' });
  assert.ok(signedVolume(stlTriangles(zUp)) > 0);
  assert.ok(Math.abs(signedVolume(stlTriangles(zUp)) - signedVolume(stlTriangles(exportStl(parts)))) < 1e-4);
  const read = readStl(zUp);
  const bounds = worldBounds(parts);
  assertClose(read.minimum, [bounds.minimum[0], -bounds.maximum[2], bounds.minimum[1]]);
  assertClose(read.maximum, [bounds.maximum[0], -bounds.minimum[2], bounds.maximum[1]]);
});

test('Z-up rotates OBJ normals along with the vertices', () => {
  const normalsOf = text => text.split('\n').filter(line => line.startsWith('vn ')).map(line => line.split(' ').slice(1).map(Number));
  const yUpNormals = normalsOf(exportObj(unitCube()).obj);
  const zUpNormals = normalsOf(exportObj(unitCube(), { up: 'z' }).obj);
  assert.ok(yUpNormals.length > 0);
  yUpNormals.forEach((normal, index) => assertClose(zUpNormals[index], [normal[0], -normal[2], normal[1]]));
});

test('exports reject an unknown unit or up axis and list the allowed values', () => {
  for (const exporter of [exportStl, exportObj, exportPly]) {
    assert.throws(() => exporter(unitCube(), { unit: 'km' }), /unit is km; use m, cm, mm, in, ft/);
    assert.throws(() => exporter(unitCube(), { up: 'x' }), /up is x; use y, z/);
  }
});

test('PLY writes a binary little-endian file with world positions, normals, colors and the same triangles', () => {
  const colored = { name: 'cube', geometry: { ...box(), colors: new Float32Array(box().positions.length).fill(0.5) }, matrix: IDENTITY_MATRIX };
  const plain = placed(box(), [3, 0, 0]);
  const plainRead = readPly(exportPly([plain]));
  assert.equal(plainRead.hasColors, false);
  assert.equal(plainRead.hasNormals, true);
  const read = readPly(exportPly([colored], { unit: 'mm' }));
  assert.equal(read.faces.length, box().indices.length / 3);
  assert.equal(read.vertices.length, box().positions.length / 3);
  assert.deepEqual(read.vertices[0].color, [128, 128, 128]);
  const xs = read.vertices.map(vertex => vertex.position[0]);
  assert.equal(Math.max(...xs) - Math.min(...xs), 1000);
  const mixed = readPly(exportPly([colored, plain]));
  assert.equal(mixed.hasColors, false, 'colors are written only when every part has them');
  assert.equal(mixed.faces.length, expectedTriangleCount([colored, plain]));
  assert.equal(Math.max(...mixed.faces.flat()), mixed.vertices.length - 1);
});

test('PLY bytes are stable across runs and keep outward winding under Z-up', () => {
  const options = { unit: 'cm', up: 'z' };
  assert.deepEqual(new Uint8Array(exportPly(sceneParts(), options)), new Uint8Array(exportPly(sceneParts(), options)));
  const read = readPly(exportPly(unitCube(), { up: 'z' }));
  const triangles = read.faces.map(face => face.map(index => read.vertices[index].position));
  assert.ok(signedVolume(triangles) > 0);
});
