import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { box, sphere } from '../src/geometry.js';
import {
  applyMeshEdits,
  createMeshData,
  deriveEdges,
  editMesh,
  evaluateMeshStack,
  lintMesh,
  meshBounds,
  meshFromGeometry,
  signedVolume,
  surfaceDeviation,
  validateTopology,
} from '../src/mesh.js';
import { faceNormals } from '../src/mesh-normals.js';
import { subdivideMesh } from '../src/mesh-subdivide.js';
import { decimateMesh } from '../src/mesh-decimate.js';
import { remeshGridSize, remeshMesh } from '../src/mesh-remesh.js';
import { markEdges } from '../src/mesh-hard-surface.js';
import { createAgentScene } from '../src/agent-scene.js';

function buildQuadCube() {
  return createMeshData({
    positions: new Float32Array([
      -0.5, -0.5, -0.5,
       0.5, -0.5, -0.5,
       0.5,  0.5, -0.5,
      -0.5,  0.5, -0.5,
      -0.5, -0.5,  0.5,
       0.5, -0.5,  0.5,
       0.5,  0.5,  0.5,
      -0.5,  0.5,  0.5,
    ]),
    faceOffsets: new Uint32Array([0, 4, 8, 12, 16, 20, 24]),
    cornerVertices: new Uint32Array([
      0, 3, 2, 1,
      4, 5, 6, 7,
      0, 1, 5, 4,
      1, 2, 6, 5,
      2, 3, 7, 6,
      3, 0, 4, 7,
    ]),
  });
}

function buildSubdividedPlaneGrid(divisions = 2) {
  const stride = divisions + 1;
  const positions = [];
  for (let row = 0; row <= divisions; row++) {
    for (let column = 0; column <= divisions; column++) {
      positions.push((column / divisions) * 2 - 1, 0, (row / divisions) * 2 - 1);
    }
  }
  const corners = [];
  const offsets = [0];
  for (let row = 0; row < divisions; row++) {
    for (let column = 0; column < divisions; column++) {
      const topLeft = row * stride + column;
      const bottomLeft = (row + 1) * stride + column;
      corners.push(topLeft, bottomLeft, bottomLeft + 1, topLeft + 1);
      offsets.push(corners.length);
    }
  }
  return createMeshData({
    positions: new Float32Array(positions),
    faceOffsets: new Uint32Array(offsets),
    cornerVertices: new Uint32Array(corners),
  });
}

test('decimateMesh planar collapses flat subdivided regions and honors delimit barriers', () => {
  const cube = buildQuadCube();
  const creased = markEdges(cube, new Uint8Array(cube.edgeCount).fill(1), { crease: 10 }).mesh;
  const subCube = subdivideMesh(creased, { levels: 1 });
  assert.equal(subCube.faceCount, 24);

  const flattened = decimateMesh(subCube, { mode: 'planar', angleLimit: 5 });
  assert.equal(flattened.faces.after, 6);
  assert.equal(flattened.mesh.vertexCount, 8);
  assert.equal(flattened.reachedTarget, true);
  assert.equal(flattened.mode, 'planar');
  validateTopology(editMesh(flattened.mesh));

  const alreadyFlat = decimateMesh(cube, { mode: 'planar', angleLimit: 5 });
  assert.equal(alreadyFlat.faces.after, 6);
  assert.equal(alreadyFlat.reachedTarget, true);

  const grid = buildSubdividedPlaneGrid(2);
  const splitByBoundary = decimateMesh(grid, { mode: 'planar', allBoundaries: false });
  assert.equal(splitByBoundary.faces.after, 1);
  assert.equal(splitByBoundary.mesh.vertexCount, 8);
  const dissolvedBoundary = decimateMesh(grid, { mode: 'planar', allBoundaries: true });
  assert.equal(dissolvedBoundary.faces.after, 1);
  assert.equal(dissolvedBoundary.mesh.vertexCount, 4);

  const seamMask = new Uint8Array(grid.edgeCount);
  for (let edgeIndex = 0; edgeIndex < grid.edgeCount; edgeIndex++) {
    const first = grid.edgeVertices[edgeIndex * 2];
    const second = grid.edgeVertices[edgeIndex * 2 + 1];
    if (Math.abs(grid.positions[first * 3]) < 1e-4 && Math.abs(grid.positions[second * 3]) < 1e-4) {
      seamMask[edgeIndex] = 1;
    }
  }
  const seamGrid = markEdges(grid, seamMask, { seam: true, sharp: true }).mesh;
  const seamProtected = decimateMesh(seamGrid, { mode: 'planar', delimit: ['seam'] });
  assert.equal(seamProtected.faces.after, 2);
  const sharpProtected = decimateMesh(seamGrid, { mode: 'planar', delimit: ['sharp'] });
  assert.equal(sharpProtected.faces.after, 2);

  const slottedGrid = createMeshData({
    positions: grid.positions,
    faceOffsets: grid.faceOffsets,
    cornerVertices: grid.cornerVertices,
    attributes: {
      face: {
        material_slot: { data: new Uint8Array([0, 1, 0, 1]), size: 1 },
      },
    },
  });
  const materialProtected = decimateMesh(slottedGrid, { mode: 'planar', delimit: ['material'] });
  assert.equal(materialProtected.faces.after, 2);

  const derivedUv = deriveEdges(grid.vertexCount, grid.faceOffsets, grid.cornerVertices);
  const cornerUvs = new Float32Array(grid.cornerCount * 2);
  for (let faceIndex = 0; faceIndex < grid.faceCount; faceIndex++) {
    const start = grid.faceOffsets[faceIndex];
    const shift = faceIndex % 2 === 1 ? 0.5 : 0;
    for (let corner = start; corner < grid.faceOffsets[faceIndex + 1]; corner++) {
      const vertex = grid.cornerVertices[corner];
      cornerUvs[corner * 2] = grid.positions[vertex * 3] + shift;
      cornerUvs[corner * 2 + 1] = grid.positions[vertex * 3 + 2];
    }
  }
  const uvGrid = createMeshData({
    positions: grid.positions,
    faceOffsets: grid.faceOffsets,
    cornerVertices: grid.cornerVertices,
    edgeVertices: derivedUv.edgeVertices,
    cornerEdges: derivedUv.cornerEdges,
    attributes: { corner: { uv: { data: cornerUvs, size: 2 } } },
  });
  const uvProtected = decimateMesh(uvGrid, { mode: 'planar', delimit: ['uv'] });
  assert.equal(uvProtected.faces.after, 2);
});

test('decimateMesh unsubdivide reverses even and odd levels and stops cleanly on triangles', () => {
  const cube = buildQuadCube();
  const subOne = subdivideMesh(cube, { levels: 1 });
  const subTwo = subdivideMesh(cube, { levels: 2 });

  const reversedOne = decimateMesh(subOne, { mode: 'unsubdivide', iterations: 2 });
  assert.equal(reversedOne.faces.after, 6);
  assert.equal(reversedOne.iterationsApplied, 2);
  assert.equal(reversedOne.reachedTarget, true);

  const reversedTwo = decimateMesh(subTwo, { mode: 'unsubdivide', iterations: 4 });
  assert.equal(reversedTwo.faces.after, 6);
  assert.equal(reversedTwo.iterationsApplied, 4);
  assert.equal(reversedTwo.reachedTarget, true);

  const halfStep = decimateMesh(subOne, { mode: 'unsubdivide', iterations: 1 });
  assert.equal(halfStep.iterationsApplied, 1);
  assert.equal(halfStep.reachedTarget, true);
  assert.ok(halfStep.faces.after < subOne.faceCount);
  assert.ok(signedVolume(halfStep.mesh) > 0.1);

  const triSphere = meshFromGeometry(sphere(16, 10));
  const stopped = decimateMesh(triSphere, { mode: 'unsubdivide', iterations: 2 });
  assert.equal(stopped.reachedTarget, false);
  assert.equal(stopped.iterationsApplied, 0);
  assert.equal(stopped.faces.after, triSphere.faceCount);
});

test('remeshMesh supports voxel, blocks, smooth, sharp modes and resolution up to 256', () => {
  const cube = buildQuadCube();
  const bumpySphere = meshFromGeometry(sphere(24, 14));

  const voxelCube = remeshMesh(cube, { mode: 'voxel', resolution: 12 });
  const blocksCube = remeshMesh(cube, { mode: 'blocks', resolution: 12 });
  const smoothSphere = remeshMesh(bumpySphere, { mode: 'smooth', resolution: 16, smoothIterations: 3 });
  const sharpCube = remeshMesh(cube, { mode: 'sharp', resolution: 12, sharpness: 1.5 });

  for (const result of [voxelCube, blocksCube, smoothSphere, sharpCube]) {
    assert.ok(result.mesh.faceCount >= 6);
    assert.ok(signedVolume(result.mesh) > 0.4);
    assert.deepEqual(lintMesh(result.mesh).problems, []);
  }

  const blockNormals = faceNormals(blocksCube.mesh).normals;
  for (let faceIndex = 0; faceIndex < blocksCube.mesh.faceCount; faceIndex++) {
    const nx = Math.abs(blockNormals[faceIndex * 3]);
    const ny = Math.abs(blockNormals[faceIndex * 3 + 1]);
    const nz = Math.abs(blockNormals[faceIndex * 3 + 2]);
    const dominant = Math.max(nx, ny, nz);
    assert.ok(dominant > 0.999, `blocks face ${faceIndex} must be axis-aligned`);
  }

  const voxelMax = Math.max(...meshBounds(voxelCube.mesh).max.map(Math.abs));
  const sharpMax = Math.max(...meshBounds(sharpCube.mesh).max.map(Math.abs));
  assert.ok(sharpMax >= voxelMax - 1e-4, `sharp mode (${sharpMax}) should keep crisp corners vs voxel (${voxelMax})`);

  const voxelDeviation = surfaceDeviation(smoothSphere.mesh, bumpySphere).hausdorff;
  assert.ok(voxelDeviation < 0.25);

  const highResGrid = remeshGridSize(cube, { resolution: 220 });
  assert.ok(highResGrid.edge > 0);
  assert.throws(() => remeshGridSize(cube, { resolution: 257 }), /over the limits/);
  assert.throws(() => remeshMesh(cube, { mode: 'unknown', resolution: 12 }), /voxel, blocks, smooth, sharp/);
});

test('decimate and remesh modes run through applyMeshEdits, evaluateMeshStack, and createAgentScene', () => {
  const cube = meshFromGeometry(box(0, 1));
  const editedPlanar = applyMeshEdits(cube, [
    { op: 'subdivide', levels: 1, crease: { all: true }, sharpness: 10 },
    { op: 'decimate', mode: 'planar', angleLimit: 5 },
  ]);
  assert.equal(editedPlanar.results[1].faces.after, 6);

  const editedUnsub = applyMeshEdits(cube, [
    { op: 'subdivide', levels: 1 },
    { op: 'decimate', mode: 'unsubdivide', iterations: 2 },
  ]);
  assert.equal(editedUnsub.results[1].faces.after, 6);
  assert.equal(editedUnsub.results[1].iterationsApplied, 2);

  const stackedRemesh = evaluateMeshStack(cube, [
    { op: 'remesh', mode: 'blocks', resolution: 10 },
  ]);
  assert.equal(stackedRemesh.results[0].mode, 'blocks');
  assert.ok(signedVolume(stackedRemesh.mesh) > 0.5);

  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      {
        id: 'widget',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [
          { op: 'subdivide', levels: 1 },
          { op: 'decimate', mode: 'unsubdivide', iterations: 2 },
        ],
        stack: [
          { op: 'remesh', mode: 'sharp', resolution: 10, sharpness: 1.2 },
        ],
      },
    ],
    materials: [{ id: 'clay', color: [0.6, 0.5, 0.4] }],
    nodes: [{ id: 'piece', geometry: 'widget', material: 'clay' }],
  });
  const report = scene.inspectMeshes({ geometries: ['widget'] }).meshes[0];
  assert.equal(report.edits.length, 2);
  assert.equal(report.stack.length, 1);
  assert.ok(report.counts.faces >= 6);
});
