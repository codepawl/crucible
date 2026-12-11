import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { box, grid } from '../src/geometry.js';
import { meshFromGeometry, applyMeshEdits, tagCounts, facesWithTag } from '../src/mesh.js';
import { solidifyMesh } from '../src/mesh-stack.js';
import { normalizeMeshEdits, normalizeMeshStack, evaluateMeshStack } from '../src/mesh-recipe.js';

// Issue 3752: solidify takes a vertex group, a thickness clamp, rim switches and material slot offsets.
const plane = () => meshFromGeometry(grid(1));
const openCup = () => applyMeshEdits(meshFromGeometry(box(0, 1)), [{ op: 'delete', select: { tag: 'top' } }]).mesh;

function withGroup(mesh, name, weights) {
  const point = { ...mesh.attributes.point, [`group:${name}`]: { data: Float32Array.from(weights), size: 1 } };
  return { ...mesh, attributes: { ...mesh.attributes, point } };
}

function digest(mesh) {
  const text = JSON.stringify([
    Array.from(mesh.positions), Array.from(mesh.faceOffsets), Array.from(mesh.cornerVertices),
    Object.fromEntries(Object.entries(mesh.attributes.face).map(([name, attribute]) => [name, Array.from(attribute.data)])),
  ]);
  return createHash('sha1').update(text).digest('hex').slice(0, 8);
}

const innerZ = (mesh, vertex) => mesh.positions[(mesh.vertexCount / 2 + vertex) * 3 + 2];

test('default options give the same bytes as solidify did before the options existed', () => {
  // The digests were taken from the solidify of the commit before this change.
  assert.equal(digest(solidifyMesh(meshFromGeometry(grid(2)), { thickness: 0.1 })), 'd50248b1');
  assert.equal(digest(solidifyMesh(meshFromGeometry(grid(2)), { thickness: 0.1, offset: 0, evenThickness: false })), 'd12c33c4');
  assert.equal(digest(solidifyMesh(openCup(), { thickness: 0.1 })), '7c797beb');
  const explicit = { thickness: 0.1, rim: true, rimOnly: false, clamp: 0, materialOffset: 0, rimMaterialOffset: 0 };
  assert.equal(digest(solidifyMesh(openCup(), explicit)), '7c797beb');
});

test('a vertex group scales the thickness between groupFactor and 1', () => {
  const mesh = withGroup(plane(), 'mask', [0, 1, 0, 1]);
  const result = solidifyMesh(mesh, { thickness: 1, group: 'mask', groupFactor: 0.25 });
  const thicknessAt = vertex => -innerZ(result, vertex);
  assert.deepEqual([0, 1, 2, 3].map(thicknessAt), [0.25, 1, 0.25, 1]);
  const flat = solidifyMesh(mesh, { thickness: 0.4, group: 'mask' });
  assert.deepEqual([0, 1, 2, 3].map(vertex => innerZ(flat, vertex)), [0, -0.4, 0, -0.4].map(Math.fround), 'groupFactor defaults to 0');
  const half = withGroup(plane(), 'mask', [0.5, 0.5, 0.5, 0.5]);
  assert.equal(-innerZ(solidifyMesh(half, { thickness: 0.4, group: 'mask', groupFactor: 0.5 }), 0), Math.fround(0.4 * 0.75));
});

test('an unknown vertex group names the groups the mesh has', () => {
  assert.throws(() => solidifyMesh(withGroup(plane(), 'mask', [1, 1, 1, 1]), { thickness: 0.1, group: 'nope' }), /Unknown vertex group nope\. Known groups: mask/);
});

test('clamp limits the thickness at a vertex to a fraction of its shortest edge', () => {
  const mesh = plane();
  mesh.positions[3] = -0.4;
  const result = solidifyMesh(mesh, { thickness: 1, evenThickness: false, clamp: 0.5 });
  const depths = [0, 1, 2, 3].map(vertex => Math.round(-innerZ(result, vertex) * 1e5) / 1e5);
  assert.deepEqual(depths, [0.05, 0.05, 0.5, 0.5], 'the two ends of the 0.1 edge get half of 0.1, the rest half of a unit edge');
  const unclamped = solidifyMesh(mesh, { thickness: 1, evenThickness: false });
  assert.deepEqual([0, 1, 2, 3].map(vertex => -innerZ(unclamped, vertex)), [1, 1, 1, 1]);
  const loose = solidifyMesh(mesh, { thickness: 0.01, evenThickness: false, clamp: 0.5 });
  assert.equal(-innerZ(loose, 0), Math.fround(0.01), 'a wall already thinner than the limit is untouched');
});

test('rim false leaves the borders open and rimOnly keeps only the rim', () => {
  const cup = openCup();
  assert.equal(cup.faceCount, 5);
  const full = solidifyMesh(cup, { thickness: 0.1 });
  assert.equal(full.faceCount, 14);
  const open = solidifyMesh(cup, { thickness: 0.1, rim: false });
  assert.equal(open.faceCount, 10);
  assert.equal(tagCounts(open)['solidify.rim'], undefined);
  const only = solidifyMesh(cup, { thickness: 0.1, rimOnly: true });
  assert.equal(only.faceCount, 4);
  assert.equal(tagCounts(only)['solidify.rim'], 4);
  assert.equal(tagCounts(only)['solidify.inner'], undefined);
  assert.equal(only.vertexCount, 8, 'only the vertices on the border are kept, in both shells');
  assert.throws(() => solidifyMesh(meshFromGeometry(box(0, 1)), { thickness: 0.1, rimOnly: true }), /rimOnly needs an open border/);
});

test('material offsets shift the slot of the inner and rim faces only', () => {
  const bare = openCup();
  const face = { ...bare.attributes.face, material_slot: { data: new Uint8Array(bare.faceCount).fill(1), size: 1 } };
  const cup = { ...bare, attributes: { ...bare.attributes, face } };
  const result = solidifyMesh(cup, { thickness: 0.1, materialOffset: 2, rimMaterialOffset: 5 });
  const slots = Array.from(result.attributes.face.material_slot.data);
  assert.deepEqual(slots, [1, 1, 1, 1, 1, 3, 3, 3, 3, 3, 6, 6, 6, 6]);
  const rimOnly = solidifyMesh(cup, { thickness: 0.1, rimOnly: true, rimMaterialOffset: 5 });
  assert.deepEqual(Array.from(rimOnly.attributes.face.material_slot.data), [6, 6, 6, 6]);
  assert.throws(() => solidifyMesh(cup, { thickness: 0.1, materialOffset: 15 }), /slot 16, over the last slot 15/);
});

test('rim faces keep their rim tag and inner faces their inner tag', () => {
  const result = solidifyMesh(openCup(), { thickness: 0.1 });
  assert.equal(facesWithTag(result, 'solidify.inner').length, 5);
  assert.equal(facesWithTag(result, 'solidify.rim').length, 4);
});

test('the edit normalizer accepts the options and names bad values', () => {
  const [good] = normalizeMeshEdits([{ op: 'solidify', thickness: 0.1, group: 'mask', groupFactor: 0.25, clamp: 0.5, rim: true, rimOnly: true, materialOffset: 1, rimMaterialOffset: 2 }]);
  assert.deepEqual([good.group, good.groupFactor, good.clamp, good.rim, good.rimOnly, good.materialOffset, good.rimMaterialOffset], ['mask', 0.25, 0.5, true, true, 1, 2]);
  const [plain] = normalizeMeshEdits([{ op: 'solidify', thickness: 0.1 }]);
  assert.deepEqual(Object.keys(plain).sort(), ['evenThickness', 'name', 'offset', 'op', 'thickness']);
  const bad = edit => () => normalizeMeshEdits([{ op: 'solidify', thickness: 0.1, ...edit }]);
  assert.throws(bad({ group: 'bad name' }), /group.*"bad name".*naming a vertex group/);
  assert.throws(bad({ group: 'mask', groupFactor: 2 }), /groupFactor.*2/);
  assert.throws(bad({ groupFactor: 0.5 }), /groupFactor.*used with group/);
  assert.throws(bad({ clamp: -1 }), /clamp.*-1/);
  assert.throws(bad({ rim: 'yes' }), /rim.*yes.*true or false/);
  assert.throws(bad({ rimOnly: true, rim: false }), /rimOnly.*used with rim true/);
  assert.throws(bad({ materialOffset: 1.5 }), /materialOffset.*1\.5/);
  assert.throws(bad({ rimMaterialOffset: 16 }), /rimMaterialOffset.*16/);
});

test('a solidify stack node reads a vertex group written by an earlier edit', () => {
  const grouped = applyMeshEdits(plane(), [{ op: 'vertex_group', name: 'ramp', select: { all: true }, gradient: { axis: 'x', range: [-0.5, 0.5], weights: [0, 1] } }]).mesh;
  const stack = normalizeMeshStack([{ op: 'solidify', thickness: 1, evenThickness: false, group: 'ramp', groupFactor: 0.5, rimOnly: true }]);
  const { mesh } = evaluateMeshStack(grouped, stack, {});
  assert.equal(mesh.faceCount, 4, 'a single quad has four border edges');
  const lows = Array.from({ length: mesh.vertexCount }, (_, vertex) => mesh.positions[vertex * 3 + 2]);
  assert.deepEqual([...new Set(lows)].sort(), [-1, -0.5, 0].sort(), 'x = -0.5 holds half the thickness, x = 0.5 the whole');
});

function signedVolume(mesh) {
  let volume = 0;
  for (let face = 0; face < mesh.faceCount; face++) {
    const start = mesh.faceOffsets[face];
    const end = mesh.faceOffsets[face + 1];
    const origin = mesh.positions.subarray(mesh.cornerVertices[start] * 3, mesh.cornerVertices[start] * 3 + 3);
    for (let corner = start + 1; corner + 1 < end; corner++) {
      const near = mesh.positions.subarray(mesh.cornerVertices[corner] * 3, mesh.cornerVertices[corner] * 3 + 3);
      const far = mesh.positions.subarray(mesh.cornerVertices[corner + 1] * 3, mesh.cornerVertices[corner + 1] * 3 + 3);
      volume += (
        origin[0] * (near[1] * far[2] - near[2] * far[1])
        + origin[1] * (near[2] * far[0] - near[0] * far[2])
        + origin[2] * (near[0] * far[1] - near[1] * far[0])
      ) / 6;
    }
  }
  return volume;
}

test('the wall of a solidified plane winds outward, so a unit plane 0.1 thick has a signed volume of 0.1', () => {
  const solid = solidifyMesh(plane(), { thickness: 0.1 });
  assert.ok(Math.abs(signedVolume(solid) - 0.1) < 1e-6, `signed volume was ${signedVolume(solid)}`);
  const halfWall = solidifyMesh(withGroup(plane(), 'thin', new Array(plane().vertexCount).fill(0)), { thickness: 0.1, group: 'thin', groupFactor: 0.5 });
  assert.ok(Math.abs(signedVolume(halfWall) - signedVolume(solid) / 2) < 1e-6);
});
