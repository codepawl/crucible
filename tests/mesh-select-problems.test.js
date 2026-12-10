import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../src/geometry.js';
import { createMeshData, meshFromGeometry } from '../src/mesh.js';
import { MESH_PROBLEMS, GEOMETRY_PROBLEMS, lintMesh } from '../src/mesh-lint.js';
import { selectFaces, countSelected } from '../src/mesh-select.js';
import { selectEdges, edgeFaces } from '../src/mesh-bevel.js';
import { selectVertices } from '../src/mesh-dissolve.js';
import { createAgentScene } from '../src/agent-scene.js';
import { AGENT_SCENE_CAPABILITIES } from '../src/agent-scene-capabilities.js';

function build(positions, faces) {
  const faceOffsets = [0];
  const cornerVertices = [];
  for (const face of faces) {
    cornerVertices.push(...face);
    faceOffsets.push(cornerVertices.length);
  }
  return createMeshData({
    positions: new Float32Array(positions.flat()),
    faceOffsets: new Uint32Array(faceOffsets),
    cornerVertices: new Uint32Array(cornerVertices),
  });
}

function cubeParts() {
  const cube = meshFromGeometry(box(0, 1));
  const positions = [];
  for (let vertex = 0; vertex < cube.vertexCount; vertex++) positions.push([...cube.positions.subarray(vertex * 3, vertex * 3 + 3)]);
  const faces = [];
  for (let face = 0; face < cube.faceCount; face++) faces.push([...cube.cornerVertices.subarray(cube.faceOffsets[face], cube.faceOffsets[face + 1])]);
  return { positions, faces };
}

const cube = () => meshFromGeometry(box(0, 1));

function counts(mesh, problem) {
  const rule = { problem };
  const attempt = select => {
    try {
      return countSelected(select());
    } catch {
      return null;
    }
  };
  return {
    faces: attempt(() => selectFaces(mesh, rule)),
    edges: attempt(() => selectEdges(mesh, rule, edgeFaces(mesh))),
    verts: attempt(() => selectVertices(mesh, rule)),
  };
}

function cubeWithTriangleOnEdge() {
  const { positions, faces } = cubeParts();
  const [first, second] = faces[0];
  positions.push([2, 2, 2]);
  faces.push([second, first, positions.length - 1]);
  return build(positions, faces);
}

test('non-manifold-edge picks the one edge, the three faces on it and its two ends', () => {
  const mesh = cubeWithTriangleOnEdge();
  assert.deepEqual(counts(mesh, 'non-manifold-edge'), { faces: 3, edges: 1, verts: 2 });
});

test('loose-vertex picks exactly the two added vertices and nothing else', () => {
  const { positions, faces } = cubeParts();
  positions.push([5, 5, 5], [6, 6, 6]);
  const mesh = build(positions, faces);
  const mask = selectVertices(mesh, { problem: 'loose-vertex' });
  assert.deepEqual([...mask].map((flag, vertex) => (flag ? vertex : -1)).filter(vertex => vertex >= 0), [8, 9]);
  assert.throws(() => selectFaces(mesh, { problem: 'loose-vertex' }), /selects vertices \(verts\); it has no faces/);
  assert.throws(() => selectEdges(mesh, { problem: 'loose-vertex' }, edgeFaces(mesh)), /no edges/);
});

test('boundary-edge on a single quad picks 4 edges, 1 face and 4 vertices', () => {
  const mesh = build([[0, 0, 0], [1, 0, 0], [1, 0, -1], [0, 0, -1]], [[0, 1, 2, 3]]);
  assert.deepEqual(counts(mesh, 'boundary-edge'), { faces: 1, edges: 4, verts: 4 });
});

test('inconsistent-winding picks the 4 edges of a flipped face and that one face to flip', () => {
  const { positions, faces } = cubeParts();
  faces[2].reverse();
  const mesh = build(positions, faces);
  assert.deepEqual(counts(mesh, 'inconsistent-winding'), { faces: 1, edges: 4, verts: 4 });
  const flipped = selectFaces(mesh, { problem: 'inconsistent-winding' });
  assert.equal(flipped[2], 1);
});

test('degenerate-face picks an isolated zero-area triangle, its 3 edges and 3 vertices', () => {
  const { positions, faces } = cubeParts();
  positions.push([3, 3, 3], [3, 3, 3], [3, 3, 3]);
  faces.push([8, 9, 10]);
  assert.deepEqual(counts(build(positions, faces), 'degenerate-face'), { faces: 1, edges: 3, verts: 3 });
});

test('inverted-part picks every face, edge and vertex of a cube wound inside out', () => {
  const { positions, faces } = cubeParts();
  faces.forEach(face => face.reverse());
  assert.deepEqual(counts(build(positions, faces), 'inverted-part'), { faces: 6, edges: 12, verts: 8 });
});

test('folded-face picks the shared edge of two triangles that double back, with both faces and both ends', () => {
  const mesh = build([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0.5, 0]], [[0, 1, 2], [1, 0, 3]]);
  assert.deepEqual(counts(mesh, 'folded-face'), { faces: 2, edges: 1, verts: 2 });
});

test('non-planar-quad picks the one quad that bends across its diagonal', () => {
  const mesh = build([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 1]], [[0, 1, 2, 3]]);
  assert.equal(lintMesh(mesh, { geometry: true }).problems.some(problem => problem.kind === 'non-planar-quad'), true);
  assert.deepEqual(counts(mesh, 'non-planar-quad'), { faces: 1, edges: 4, verts: 4 });
});

test('skewed-quad picks the one flat rhombus quad with a sharp corner', () => {
  const mesh = build([[0, 0, 0], [1, 0, 0], [1.9, 0.3, 0], [0.9, 0.3, 0]], [[0, 1, 2, 3]]);
  assert.deepEqual(counts(mesh, 'skewed-quad'), { faces: 1, edges: 4, verts: 4 });
});

test('a clean cube selects nothing for any selectable code', () => {
  assert.deepEqual(counts(cube(), 'non-manifold-edge'), { faces: 0, edges: 0, verts: 0 });
  assert.deepEqual(counts(cube(), 'boundary-edge'), { faces: 0, edges: 0, verts: 0 });
});

test('an unknown code fails with the list of codes, and a spatial code says why it cannot be selected', () => {
  assert.throws(() => selectFaces(cube(), { problem: 'bumpy' }), /Unknown problem code "bumpy"\. Selectable codes: non-manifold-edge, boundary-edge, inconsistent-winding, degenerate-face, inverted-part, loose-vertex, folded-face, non-planar-quad, skewed-quad\. Not selectable: .*thin-wall/);
  assert.throws(() => selectFaces(cube(), { problem: 'toString' }), /Unknown problem code "toString"/);
  assert.throws(() => selectVertices(cube(), { problem: 'thin-wall' }), /thin-wall cannot be selected: it keeps at most 256 sampled faces/);
  assert.throws(() => selectFaces(cube(), { problem: 'loose-vertex', tag: 'top' }), /Problem rule takes only "problem"/);
});

test('every code mesh_inspect can report is selectable or named as not selectable, in the capabilities text', () => {
  const notes = AGENT_SCENE_CAPABILITIES.meshEdits.selections;
  for (const code of [...Object.keys(MESH_PROBLEMS), ...Object.keys(GEOMETRY_PROBLEMS)]) {
    assert.ok(notes.includes(code), `capabilities name ${code}`);
    try {
      selectVertices(cube(), { problem: code });
    } catch (error) {
      assert.match(error.message, new RegExp(`${code} cannot be selected: `));
    }
  }
});

test('the same mesh gives the same selection every time', () => {
  const mesh = cubeWithTriangleOnEdge();
  const first = selectFaces(mesh, { problem: 'non-manifold-edge' });
  const second = selectFaces(mesh, { problem: 'non-manifold-edge' });
  assert.deepEqual([...first], [...second]);
});

test('a problem rule combines with other face rules', () => {
  const mesh = cubeWithTriangleOnEdge();
  assert.equal(countSelected(selectFaces(mesh, { not: { problem: 'non-manifold-edge' } })), 4);
});

test('through the scene: select the degenerate face by problem, delete it, and mesh_inspect no longer reports it', () => {
  const scene = createAgentScene({
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'crate', type: 'mesh', base: { type: 'box', bevel: 0 }, edits: [
      { op: 'transform_selection', select: { tag: 'top' }, scale: 1e-9 },
    ] }],
    materials: [{ id: 'm', color: [1, 1, 1] }],
    nodes: [{ id: 'crate', geometry: 'crate', material: 'm' }],
  });
  const kinds = () => scene.inspectMeshes().meshes[0].problems.map(problem => problem.kind);
  assert.deepEqual(kinds(), ['degenerate-face']);
  scene.apply([{ type: 'edit-mesh', geometry: 'crate', edits: [{ op: 'delete', select: { problem: 'degenerate-face' } }] }], { expectedRevision: 0 });
  assert.equal(scene.inspectMeshes().meshes[0].counts.faces, 5);
  assert.ok(!kinds().includes('degenerate-face'));
});
