import assert from 'node:assert/strict';
import test from 'node:test';
import { createMeshData, facesWithTag } from '../src/mesh-data.js';
import { selectEdges, edgeFaces } from '../src/mesh-bevel.js';
import { selectVertices } from '../src/mesh-dissolve.js';
import { lintMesh } from '../src/mesh-lint.js';
import { applyMeshEdits, normalizeMeshEdits } from '../src/mesh-recipe.js';
import { flipEdges, extrudeVertices, intersectFaces } from '../src/mesh-batch-ops.js';

function twoTrianglesQuad() {
  return createMeshData({
    positions: new Float32Array([
      0, 0, 0,
      1, 0, 0,
      1, 0, 1,
      0, 0, 1,
    ]),
    faceOffsets: Uint32Array.from([0, 3, 6]),
    cornerVertices: Uint32Array.from([0, 1, 2, 0, 2, 3]),
    attributes: {
      corner: {
        uv: {
          size: 2,
          data: new Float32Array([
            0, 0, 1, 0, 1, 1,
            0, 0, 1, 1, 0, 1,
          ]),
        },
      },
    },
  });
}

function twoCrossingQuads() {
  return createMeshData({
    positions: new Float32Array([
      -1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1,
      0, -1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1,
    ]),
    faceOffsets: Uint32Array.from([0, 4, 8]),
    cornerVertices: Uint32Array.from([0, 1, 2, 3, 4, 5, 6, 7]),
    attributes: {
      face: {
        'tag:cutter': { size: 1, data: new Uint8Array([0, 1]) },
      },
    },
  });
}

function triangulatedTwoQuads() {
  return createMeshData({
    positions: new Float32Array([
      0, 0, 0,
      1, 0, 0,
      2, 0, 0,
      0, 0, 1,
      1, 0, 1,
      2, 0, 1,
    ]),
    faceOffsets: Uint32Array.from([0, 3, 6, 9, 12]),
    cornerVertices: Uint32Array.from([
      0, 1, 4,
      0, 4, 3,
      1, 2, 5,
      1, 5, 4,
    ]),
  });
}

test('flip_edge flips interior triangle edges deterministically while preserving corner UVs', () => {
  const quad = twoTrianglesQuad();
  const interior = selectEdges(quad, { edges: [[0, 2]] }, edgeFaces(quad));
  const firstRun = flipEdges(quad, interior);
  const secondRun = flipEdges(quad, interior);

  assert.equal(firstRun.flippedEdges, 1);
  assert.equal(firstRun.mesh.faceCount, 2);
  assert.equal(firstRun.mesh.edgeCount, quad.edgeCount);
  assert.deepEqual([...firstRun.mesh.cornerVertices], [...secondRun.mesh.cornerVertices]);
  assert.deepEqual([...firstRun.mesh.attributes.corner.uv.data], [...secondRun.mesh.attributes.corner.uv.data]);

  const edgePairs = [];
  for (let edge = 0; edge < firstRun.mesh.edgeCount; edge++) {
    const a = firstRun.mesh.edgeVertices[edge * 2];
    const b = firstRun.mesh.edgeVertices[edge * 2 + 1];
    edgePairs.push(a < b ? `${a}:${b}` : `${b}:${a}`);
  }
  assert.ok(edgePairs.includes('1:3'), 'diagonal flips from (0,2) to (1,3)');
  assert.ok(!edgePairs.includes('0:2'), 'old diagonal (0,2) is replaced');

  const multi = triangulatedTwoQuads();
  const diags = selectEdges(multi, { edges: [[0, 4], [1, 5]] }, edgeFaces(multi));
  const flipped = flipEdges(multi, diags);
  assert.equal(flipped.flippedEdges, 2);
});

test('flip_edge rejects boundary, non-triangle, empty, and duplicate opposite edges', () => {
  const quad = twoTrianglesQuad();
  const boundary = selectEdges(quad, { edges: [[0, 1]] }, edgeFaces(quad));
  assert.throws(() => flipEdges(quad, boundary), /boundary edge/);

  assert.throws(() => flipEdges(quad, new Uint8Array(quad.edgeCount)), /empty/);

  const quads = twoCrossingQuads();
  const quadEdge = selectEdges(quads, { edges: [[0, 1]] }, edgeFaces(quads));
  assert.throws(() => flipEdges(quads, quadEdge), /boundary edge/);

  const meshQuad = applyMeshEdits(
    createMeshData({
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1]),
      faceOffsets: Uint32Array.from([0, 4]),
      cornerVertices: Uint32Array.from([0, 1, 2, 3]),
    }),
    [{ op: 'subdivide_edges', edges: { open: true }, cuts: 1 }],
  ).mesh;
  const centerEdge = selectEdges(meshQuad, { all: true }, edgeFaces(meshQuad));
  assert.throws(() => flipEdges(meshQuad, centerEdge), /only flips edges/);
});

test('extrude_verts duplicates selected vertices along offset with wire edges and passes lintMesh', () => {
  const mesh = twoTrianglesQuad();
  const mask = selectVertices(mesh, { vertices: [0, 2] });
  const outcome = extrudeVertices(mesh, mask, { offset: [0, 1.5, 0] });

  assert.equal(outcome.extrudedVertices, 2);
  assert.equal(outcome.addedEdges, 2);
  assert.equal(outcome.mesh.vertexCount, 6);
  assert.equal(outcome.mesh.edgeCount, mesh.edgeCount + 2);
  assert.equal(outcome.mesh.positions[4 * 3 + 1], 1.5);
  assert.equal(outcome.mesh.positions[5 * 3 + 1], 1.5);

  const wireEdge0 = [outcome.mesh.edgeVertices[mesh.edgeCount * 2], outcome.mesh.edgeVertices[mesh.edgeCount * 2 + 1]];
  const wireEdge1 = [outcome.mesh.edgeVertices[(mesh.edgeCount + 1) * 2], outcome.mesh.edgeVertices[(mesh.edgeCount + 1) * 2 + 1]];
  assert.deepEqual(wireEdge0, [0, 4]);
  assert.deepEqual(wireEdge1, [2, 5]);

  const lint = lintMesh(outcome.mesh);
  assert.equal(lint.ok, true);
  assert.throws(() => extrudeVertices(mesh, mask, { offset: [0, 1, 0], maxVertices: 5 }), /over the limit/);
  assert.throws(() => extrudeVertices(mesh, new Uint8Array(mesh.vertexCount), { offset: [0, 1, 0] }), /empty/);
});

test('intersect splits crossing faces deterministically without T-junctions and supports recipe execution', () => {
  const mesh = twoCrossingQuads();
  const normalized = normalizeMeshEdits([{ op: 'intersect', select: { tag: 'cutter' }, name: 'seam' }]);
  assert.equal(normalized[0].op, 'intersect');

  const first = applyMeshEdits(mesh, normalized);
  const second = applyMeshEdits(mesh, normalized);

  assert.equal(first.results[0].cutFaces, 2);
  assert.equal(first.mesh.faceCount, 4);
  assert.deepEqual([...first.mesh.positions], [...second.mesh.positions]);
  assert.deepEqual([...first.mesh.cornerVertices], [...second.mesh.cornerVertices]);
  assert.equal(facesWithTag(first.mesh, 'seam.cut').length, 4);

  const selfCut = intersectFaces(mesh, null, { name: 'self' });
  assert.equal(selfCut.cutFaces, 2);
  assert.equal(selfCut.mesh.faceCount, 4);
});

test('intersect handles interior cuts via CDT and rejects non-intersecting meshes cleanly', () => {
  const mesh = createMeshData({
    positions: new Float32Array([
      -2, 0, -2, 2, 0, -2, 2, 0, 2, -2, 0, 2,
      -0.5, -1, 0, 0.5, -1, 0, 0, 1, 0,
    ]),
    faceOffsets: Uint32Array.from([0, 4, 7]),
    cornerVertices: Uint32Array.from([0, 1, 2, 3, 4, 5, 6]),
    attributes: {
      face: {
        'tag:blade': { size: 1, data: new Uint8Array([0, 1]) },
      },
    },
  });
  const outcome = applyMeshEdits(mesh, [{ op: 'intersect', select: { tag: 'blade' }, name: 'poke' }]);
  assert.ok(outcome.results[0].cutFaces >= 2);
  assert.ok(outcome.mesh.faceCount > 2);
  const errors = lintMesh(outcome.mesh).problems.filter(problem => problem.severity === 'error');
  assert.equal(errors.every(problem => problem.kind === 'non-manifold-edge'), true);

  const disjoint = twoTrianglesQuad();
  assert.throws(() => intersectFaces(disjoint), /do not intersect/);

  const box = createMeshData({
    positions: new Float32Array([
      -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, -0.5, 0.5, 0.5,
      -0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, -0.5, 0.5, -0.5, -0.5, 0.5,
    ]),
    faceOffsets: Uint32Array.from([0, 4, 8, 12, 16, 20, 24]),
    cornerVertices: Uint32Array.from([
      0, 3, 2, 1,
      4, 5, 6, 7,
      0, 1, 5, 4,
      1, 2, 6, 5,
      2, 3, 7, 6,
      3, 0, 4, 7,
    ]),
    attributes: {
      face: {
        'tag:top': { size: 1, data: new Uint8Array([1, 0, 0, 0, 0, 0]) },
      },
    },
  });
  assert.throws(() => applyMeshEdits(box, [{ op: 'intersect', name: 'self' }]), /do not intersect/);
  assert.throws(() => applyMeshEdits(box, [{ op: 'intersect', select: { tag: 'top' }, name: 'self' }]), /do not intersect/);
});
