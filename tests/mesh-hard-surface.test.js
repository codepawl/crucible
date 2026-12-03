import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { box } from '../src/geometry.js';
import {
  applyMeshEdits,
  createMeshData,
  deriveEdges,
  editMesh,
  facesWithTag,
  lintMesh,
  meshBounds,
  meshFromGeometry,
  validateTopology,
} from '../src/mesh.js';
import { bevelEdges } from '../src/mesh-bevel.js';
import { cornerNormals, recalculateNormals } from '../src/mesh-normals.js';
import { subdivideMesh } from '../src/mesh-subdivide.js';
import { unwrapUv } from '../src/mesh-uv.js';
import { knifeCut } from '../src/mesh-knife.js';
import {
  connectVertices,
  markEdges,
  ripElements,
  slideElements,
  spinGeometry,
} from '../src/mesh-hard-surface.js';
import { evaluateMeshStack } from '../src/mesh-recipe.js';
import { createAgentScene } from '../src/agent-scene.js';

function signedVolume(mesh) {
  let volume = 0;
  for (let faceIndex = 0; faceIndex < mesh.faceCount; faceIndex++) {
    const start = mesh.faceOffsets[faceIndex];
    const end = mesh.faceOffsets[faceIndex + 1];
    const anchorOffset = mesh.cornerVertices[start] * 3;
    const ax = mesh.positions[anchorOffset];
    const ay = mesh.positions[anchorOffset + 1];
    const az = mesh.positions[anchorOffset + 2];
    for (let corner = start + 1; corner + 1 < end; corner++) {
      const bOffset = mesh.cornerVertices[corner] * 3;
      const cOffset = mesh.cornerVertices[corner + 1] * 3;
      const bx = mesh.positions[bOffset];
      const by = mesh.positions[bOffset + 1];
      const bz = mesh.positions[bOffset + 2];
      const cx = mesh.positions[cOffset];
      const cy = mesh.positions[cOffset + 1];
      const cz = mesh.positions[cOffset + 2];
      volume += (
        ax * (by * cz - bz * cy)
        + ay * (bz * cx - bx * cz)
        + az * (bx * cy - by * cx)
      ) / 6;
    }
  }
  return volume;
}

function faceNormal(mesh, faceIndex) {
  const start = mesh.faceOffsets[faceIndex];
  const end = mesh.faceOffsets[faceIndex + 1];
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let corner = start; corner < end; corner++) {
    const nextCorner = corner + 1 < end ? corner + 1 : start;
    const currentOffset = mesh.cornerVertices[corner] * 3;
    const nextOffset = mesh.cornerVertices[nextCorner] * 3;
    const cx = mesh.positions[currentOffset];
    const cy = mesh.positions[currentOffset + 1];
    const cz = mesh.positions[currentOffset + 2];
    const px = mesh.positions[nextOffset];
    const py = mesh.positions[nextOffset + 1];
    const pz = mesh.positions[nextOffset + 2];
    nx += (cy - py) * (cz + pz);
    ny += (cz - pz) * (cx + px);
    nz += (cx - px) * (cy + py);
  }
  const length = Math.hypot(nx, ny, nz) || 1;
  return [nx / length, ny / length, nz / length];
}

function buildQuadCube({ offsetX = 0, invertFaces = [] } = {}) {
  const positions = new Float32Array([
    offsetX - 0.5, -0.5, -0.5,
    offsetX + 0.5, -0.5, -0.5,
    offsetX + 0.5, 0.5, -0.5,
    offsetX - 0.5, 0.5, -0.5,
    offsetX - 0.5, -0.5, 0.5,
    offsetX + 0.5, -0.5, 0.5,
    offsetX + 0.5, 0.5, 0.5,
    offsetX - 0.5, 0.5, 0.5,
  ]);
  const quadFaces = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ];
  const invertSet = new Set(invertFaces);
  const corners = [];
  const offsets = [0];
  for (let faceIndex = 0; faceIndex < quadFaces.length; faceIndex++) {
    const faceVertices = invertSet.has(faceIndex) ? [...quadFaces[faceIndex]].reverse() : quadFaces[faceIndex];
    corners.push(...faceVertices);
    offsets.push(corners.length);
  }
  return createMeshData({
    positions,
    faceOffsets: new Uint32Array(offsets),
    cornerVertices: new Uint32Array(corners),
  });
}

function buildTwoShellCube() {
  const positions = new Float32Array([
    -2.5, -0.5, -0.5, -1.5, -0.5, -0.5, -1.5, 0.5, -0.5, -2.5, 0.5, -0.5,
    -2.5, -0.5, 0.5, -1.5, -0.5, 0.5, -1.5, 0.5, 0.5, -2.5, 0.5, 0.5,
    1.5, -0.5, -0.5, 2.5, -0.5, -0.5, 2.5, 0.5, -0.5, 1.5, 0.5, -0.5,
    1.5, -0.5, 0.5, 2.5, -0.5, 0.5, 2.5, 0.5, 0.5, 1.5, 0.5, 0.5,
  ]);
  const shellA = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
  ].map(face => [...face].reverse());
  const shellB = [
    [8, 11, 10, 9],
    [12, 13, 14, 15],
    [8, 9, 13, 12],
    [13, 9, 10, 14],
    [10, 11, 15, 14],
    [11, 8, 12, 15],
  ];
  const corners = [];
  const offsets = [0];
  for (const faceVertices of [...shellA, ...shellB]) {
    corners.push(...faceVertices);
    offsets.push(corners.length);
  }
  return createMeshData({
    positions,
    faceOffsets: new Uint32Array(offsets),
    cornerVertices: new Uint32Array(corners),
  });
}

function buildOpenChannel({ invertMiddle = true } = {}) {
  const positions = new Float32Array([
    -1, 1, -1,  -1, 1, 1,
    -1, 0, -1,  -1, 0, 1,
     1, 0, -1,   1, 0, 1,
     1, 1, -1,   1, 1, 1,
  ]);
  const middleFace = invertMiddle ? [2, 4, 5, 3] : [2, 3, 5, 4];
  const faces = [
    [0, 1, 3, 2],
    middleFace,
    [4, 5, 7, 6],
  ];
  const corners = [];
  const offsets = [0];
  for (const faceVertices of faces) {
    corners.push(...faceVertices);
    offsets.push(corners.length);
  }
  return createMeshData({
    positions,
    faceOffsets: new Uint32Array(offsets),
    cornerVertices: new Uint32Array(corners),
  });
}

function buildQuadGrid(divisions = 2) {
  const stride = divisions + 1;
  const positions = [];
  for (let row = 0; row <= divisions; row++) {
    for (let column = 0; column <= divisions; column++) {
      positions.push(
        (column / divisions) * 2 - 1,
        0,
        (row / divisions) * 2 - 1,
      );
    }
  }
  const corners = [];
  const offsets = [0];
  for (let row = 0; row < divisions; row++) {
    for (let column = 0; column < divisions; column++) {
      const topLeft = row * stride + column;
      const bottomLeft = (row + 1) * stride + column;
      const bottomRight = bottomLeft + 1;
      const topRight = topLeft + 1;
      corners.push(topLeft, bottomLeft, bottomRight, topRight);
      offsets.push(corners.length);
    }
  }
  return createMeshData({
    positions: new Float32Array(positions),
    faceOffsets: new Uint32Array(offsets),
    cornerVertices: new Uint32Array(corners),
  });
}

test('recalculateNormals fixes closed, multi-shell, open-channel, inside, edit, and stack modifier meshes', () => {
  const invertedCube = buildQuadCube({ invertFaces: [0, 1, 2, 3, 4, 5] });
  assert.ok(signedVolume(invertedCube) < -0.99);

  const outward = recalculateNormals(invertedCube);
  assert.equal(outward.flippedCount, 6);
  assert.ok(signedVolume(outward.mesh) > 0.99);
  validateTopology(editMesh(outward.mesh));
  assert.deepEqual(lintMesh(outward.mesh).problems, []);

  const inward = recalculateNormals(outward.mesh, { inside: true });
  assert.equal(inward.flippedCount, 6);
  assert.ok(signedVolume(inward.mesh) < -0.99);

  const multiShell = buildTwoShellCube();
  const fixedMulti = recalculateNormals(multiShell);
  assert.ok(fixedMulti.flippedCount >= 6);
  assert.ok(signedVolume(fixedMulti.mesh) > 1.98);
  assert.equal(lintMesh(fixedMulti.mesh).ok, true);

  const openChannel = buildOpenChannel({ invertMiddle: true });
  const fixedOpen = recalculateNormals(openChannel);
  assert.ok(fixedOpen.flippedCount >= 1);
  const middleNormal = faceNormal(fixedOpen.mesh, 1);
  assert.ok(middleNormal[1] < -0.9, `expected outward bottom normal -Y, got ${middleNormal}`);

  const edited = applyMeshEdits(invertedCube, [{ op: 'recalc_normals', inside: false }]);
  assert.ok(signedVolume(edited.mesh) > 0.99);
  assert.equal(edited.results[0].flippedFaces, 6);

  const stacked = evaluateMeshStack(invertedCube, [{ op: 'recalc_normals', inside: false }]);
  assert.ok(signedVolume(stacked.mesh) > 0.99);
  assert.equal(stacked.results[0].flippedFaces, 6);
});

test('markEdges persists seam, sharp, crease, and bevel_weight attributes and wires downstream ops', () => {
  const cube = buildQuadCube();
  const derived = deriveEdges(cube.vertexCount, cube.faceOffsets, cube.cornerVertices);
  const meshWithEdges = createMeshData({
    positions: cube.positions,
    faceOffsets: cube.faceOffsets,
    cornerVertices: cube.cornerVertices,
    edgeVertices: derived.edgeVertices,
    cornerEdges: derived.cornerEdges,
  });

  const allEdgesMask = new Uint8Array(meshWithEdges.edgeCount).fill(1);
  const partialMask = new Uint8Array(meshWithEdges.edgeCount);
  partialMask[0] = 1;
  partialMask[1] = 1;
  partialMask[2] = 1;

  const marked = markEdges(meshWithEdges, partialMask, {
    seam: true,
    sharp: true,
    crease: 2.5,
    bevelWeight: 1.0,
  });
  assert.equal(marked.markedEdges, 3);
  assert.deepEqual(Array.from(marked.mesh.attributes.edge.seam.data), Array.from(partialMask));
  assert.deepEqual(Array.from(marked.mesh.attributes.edge.sharp.data), Array.from(partialMask));
  assert.equal(marked.mesh.attributes.edge.crease.data[0], 2.5);
  assert.equal(marked.mesh.attributes.edge.bevel_weight.data[0], 1.0);

  const smoothNormals = cornerNormals(meshWithEdges, { sharpAngle: Math.PI });
  const sharpNormals = cornerNormals(marked.mesh, { sharpAngle: Math.PI });
  assert.ok(
    sharpNormals.groupNormals.length > smoothNormals.groupNormals.length,
    'marked sharp edge splits normals even at 180 deg smooth threshold',
  );

  const uncreasedSub = subdivideMesh(meshWithEdges, { levels: 2 });
  const fullCreased = markEdges(meshWithEdges, allEdgesMask, { crease: 4.0 });
  const creasedSub = subdivideMesh(fullCreased.mesh, { levels: 2 });
  assert.ok(
    meshBounds(creasedSub).max[0] > meshBounds(uncreasedSub).max[0] + 0.05,
    'stored edge.crease preserves sharper corner extent during subdivide',
  );

  const weightedBevel = bevelEdges(marked.mesh, { all: true }, {
    width: 0.1,
    segments: 2,
    useWeights: true,
    clampOverlap: true,
  });
  const partialPairs = [0, 1, 2].map(edgeIndex => [
    meshWithEdges.edgeVertices[edgeIndex * 2],
    meshWithEdges.edgeVertices[edgeIndex * 2 + 1],
  ]);
  const uniformBevel = bevelEdges(meshWithEdges, { edges: partialPairs }, {
    width: 0.1,
    segments: 2,
    clampOverlap: true,
  });
  assert.equal(weightedBevel.bevelEdges, 3);
  assert.equal(weightedBevel.mesh.faceCount, uniformBevel.mesh.faceCount);

  const edited = applyMeshEdits(meshWithEdges, [
    { op: 'mark_edge', edges: { all: true }, seam: true, sharp: true, crease: 2.0, bevelWeight: 0.8 },
    { op: 'uv_unwrap' },
  ]);
  assert.ok(edited.results[0].markedEdges === meshWithEdges.edgeCount);
  assert.ok(edited.mesh.attributes.corner.uv.data.length === edited.mesh.cornerCount * 2);

  const seamEdges = new Uint8Array(meshWithEdges.edgeCount);
  for (let edgeIndex = 0; edgeIndex < meshWithEdges.edgeCount; edgeIndex++) {
    if (edgeIndex < 5) seamEdges[edgeIndex] = 1;
  }
  const seamMesh = markEdges(meshWithEdges, seamEdges, { seam: true }).mesh;
  const unwrapped = unwrapUv(seamMesh);
  assert.equal(unwrapped.mesh.attributes.corner.uv.data.length, seamMesh.cornerCount * 2);
});

test('slideElements shifts edge rings and vertices along rails with even, flipped, and unclamped modes', () => {
  const cut = applyMeshEdits(meshFromGeometry(box(0, 1)), [
    { op: 'loop_cut', name: 'ring', edges: { along: [0, 1, 0] } },
  ]).mesh;
  const derived = deriveEdges(cut.vertexCount, cut.faceOffsets, cut.cornerVertices);
  const gridWithEdges = createMeshData({
    positions: cut.positions,
    faceOffsets: cut.faceOffsets,
    cornerVertices: cut.cornerVertices,
    edgeVertices: derived.edgeVertices,
    cornerEdges: derived.cornerEdges,
  });

  const ringEdges = new Uint8Array(gridWithEdges.edgeCount);
  for (let edgeIndex = 0; edgeIndex < gridWithEdges.edgeCount; edgeIndex++) {
    const vertA = gridWithEdges.edgeVertices[edgeIndex * 2];
    const vertB = gridWithEdges.edgeVertices[edgeIndex * 2 + 1];
    if (Math.abs(gridWithEdges.positions[vertA * 3 + 1]) < 1e-4 && Math.abs(gridWithEdges.positions[vertB * 3 + 1]) < 1e-4) {
      ringEdges[edgeIndex] = 1;
    }
  }

  const slidUp = slideElements(gridWithEdges, { edgeMask: ringEdges, factor: 0.4 });
  assert.equal(slidUp.movedVertices, 4);
  const upBounds = meshBounds(slidUp.mesh);
  assert.ok(upBounds.min[1] <= -0.49 && upBounds.max[1] >= 0.49);

  const slidDown = slideElements(gridWithEdges, { edgeMask: ringEdges, factor: -0.4 });
  assert.equal(slidDown.movedVertices, 4);

  const singleVertMask = new Uint8Array(gridWithEdges.vertexCount);
  for (let vertIndex = 0; vertIndex < gridWithEdges.vertexCount; vertIndex++) {
    if (Math.abs(gridWithEdges.positions[vertIndex * 3 + 1]) < 1e-4) {
      singleVertMask[vertIndex] = 1;
      break;
    }
  }
  const slidVertex = slideElements(gridWithEdges, { vertexMask: singleVertMask, factor: 0.5 });
  assert.equal(slidVertex.movedVertices, 1);

  const skewedPositions = new Float32Array([
    -1, 0, 0,   0, 0, 0,   3, 0, 0,
    -1, 1, 0,   0, 1, 0,   3, 1, 0,
  ]);
  const skewedFaces = createMeshData({
    positions: skewedPositions,
    faceOffsets: new Uint32Array([0, 4, 8]),
    cornerVertices: new Uint32Array([0, 1, 4, 3, 1, 2, 5, 4]),
  });
  const skewedDerived = deriveEdges(skewedFaces.vertexCount, skewedFaces.faceOffsets, skewedFaces.cornerVertices);
  const skewedMesh = createMeshData({
    positions: skewedFaces.positions,
    faceOffsets: skewedFaces.faceOffsets,
    cornerVertices: skewedFaces.cornerVertices,
    edgeVertices: skewedDerived.edgeVertices,
    cornerEdges: skewedDerived.cornerEdges,
  });
  const centerEdge = new Uint8Array(skewedMesh.edgeCount);
  for (let edgeIndex = 0; edgeIndex < skewedMesh.edgeCount; edgeIndex++) {
    const vertA = skewedMesh.edgeVertices[edgeIndex * 2];
    const vertB = skewedMesh.edgeVertices[edgeIndex * 2 + 1];
    if ((vertA === 1 && vertB === 4) || (vertA === 4 && vertB === 1)) {
      centerEdge[edgeIndex] = 1;
    }
  }
  const propSlide = slideElements(skewedMesh, { edgeMask: centerEdge, factor: 0.5 });
  const evenSlide = slideElements(skewedMesh, { edgeMask: centerEdge, factor: 0.5, even: true });
  const flippedSlide = slideElements(skewedMesh, { edgeMask: centerEdge, factor: 0.5, even: true, flipped: true });
  const unclampedSlide = slideElements(skewedMesh, { edgeMask: centerEdge, factor: 1.5, clamp: false });
  assert.ok(Math.abs(evenSlide.mesh.positions[1 * 3] - propSlide.mesh.positions[1 * 3]) > 0.1);
  assert.ok(Math.abs(flippedSlide.mesh.positions[1 * 3] - evenSlide.mesh.positions[1 * 3]) > 0.1);
  assert.ok(unclampedSlide.mesh.positions[1 * 3] > 3.1, 'clamp: false overshoots rail endpoint');
});

test('ripElements splits edges and vertices cleanly and bridges gaps when fill is true', () => {
  const grid = buildQuadGrid(2);
  const derived = deriveEdges(grid.vertexCount, grid.faceOffsets, grid.cornerVertices);
  const mesh = createMeshData({
    positions: grid.positions,
    faceOffsets: grid.faceOffsets,
    cornerVertices: grid.cornerVertices,
    edgeVertices: derived.edgeVertices,
    cornerEdges: derived.cornerEdges,
  });

  const interiorEdgeMask = new Uint8Array(mesh.edgeCount);
  for (let edgeIndex = 0; edgeIndex < mesh.edgeCount; edgeIndex++) {
    const vertA = mesh.edgeVertices[edgeIndex * 2];
    const vertB = mesh.edgeVertices[edgeIndex * 2 + 1];
    if (Math.abs(mesh.positions[vertA * 3]) < 1e-4 && Math.abs(mesh.positions[vertB * 3]) < 1e-4) {
      interiorEdgeMask[edgeIndex] = 1;
    }
  }
  const rippedEdge = ripElements(mesh, {
    edgeMask: interiorEdgeMask,
    offset: [0.3, 0, 0],
    fill: true,
    name: 'tear',
  });
  assert.ok(rippedEdge.rippedVertices >= 2);
  assert.ok(rippedEdge.addedFaces >= 1);
  assert.ok(facesWithTag(rippedEdge.mesh, 'tear.fill').length === rippedEdge.addedFaces);
  assert.ok(rippedEdge.mesh.vertexCount > mesh.vertexCount);

  const centerVertMask = new Uint8Array(mesh.vertexCount);
  centerVertMask[4] = 1;
  const rippedVertex = ripElements(mesh, {
    vertexMask: centerVertMask,
    offset: [0, 0.25, 0],
  });
  assert.ok(rippedVertex.rippedVertices >= 1);
  assert.ok(rippedVertex.mesh.vertexCount > mesh.vertexCount);
});

test('spinGeometry sweeps closed rings, open capped arcs, dupli copies, edge strips, and enforces limits', () => {
  const panel = createMeshData({
    positions: new Float32Array([
      2, -0.5, 0,
      3, -0.5, 0,
      3, 0.5, 0,
      2, 0.5, 0,
    ]),
    faceOffsets: new Uint32Array([0, 4]),
    cornerVertices: new Uint32Array([0, 1, 2, 3]),
  });

  const fullSpin = spinGeometry(panel, {
    faceMask: new Uint8Array([1]),
    center: [0, 0, 0],
    axis: [0, 1, 0],
    angle: 360,
    steps: 8,
    autoMerge: true,
    name: 'ring',
  });
  assert.equal(fullSpin.steps, 8);
  assert.ok(fullSpin.addedFaces >= 32);
  assert.equal(lintMesh(fullSpin.mesh).ok, true, JSON.stringify(lintMesh(fullSpin.mesh).problems));

  const openSpin = spinGeometry(panel, {
    faceMask: new Uint8Array([1]),
    center: [0, 0, 0],
    axis: [0, 1, 0],
    angle: 90,
    steps: 4,
    name: 'arc',
  });
  assert.ok(facesWithTag(openSpin.mesh, 'arc.spin').length > 0);
  assert.ok(facesWithTag(openSpin.mesh, 'arc.cap').length >= 1);

  const dupliSpin = spinGeometry(panel, {
    faceMask: new Uint8Array([1]),
    center: [0, 0, 0],
    axis: [0, 1, 0],
    angle: 180,
    steps: 3,
    dupli: true,
    name: 'clone',
  });
  assert.equal(dupliSpin.mesh.faceCount, 4);

  const panelEdges = deriveEdges(panel.vertexCount, panel.faceOffsets, panel.cornerVertices);
  const wireProfile = createMeshData({
    positions: panel.positions,
    faceOffsets: panel.faceOffsets,
    cornerVertices: panel.cornerVertices,
    edgeVertices: panelEdges.edgeVertices,
    cornerEdges: panelEdges.cornerEdges,
  });
  const outerEdgeMask = new Uint8Array(wireProfile.edgeCount);
  outerEdgeMask[1] = 1;
  const spunWire = spinGeometry(wireProfile, {
    edgeMask: outerEdgeMask,
    center: [0, 0, 0],
    axis: [0, 1, 0],
    angle: 180,
    steps: 6,
    name: 'lathe',
  });
  assert.equal(spunWire.addedFaces, 6);
  assert.equal(facesWithTag(spunWire.mesh, 'lathe.spin').length, 6);

  assert.throws(() => spinGeometry(panel, {
    faceMask: new Uint8Array([1]),
    steps: 100,
    maxFaces: 20,
  }), /budget|limit|maxFaces/i);
});

test('connectVertices splits same-face diagonals, walks across multi-face grids, and skips adjacent vertices', () => {
  const grid = buildQuadGrid(2);

  const diagonal = connectVertices(grid, [0, 4], { name: 'diag' });
  assert.equal(diagonal.splitFaces, 1);
  assert.equal(diagonal.mesh.faceCount, grid.faceCount + 1);
  assert.equal(facesWithTag(diagonal.mesh, 'diag.cut').length, 2);

  const multiFace = connectVertices(grid, [0, 8], { name: 'path' });
  assert.ok(multiFace.splitFaces >= 2);
  assert.ok(multiFace.mesh.faceCount > grid.faceCount);
  assert.ok(facesWithTag(multiFace.mesh, 'path.cut').length >= 2);

  const adjacent = connectVertices(grid, [0, 1]);
  assert.equal(adjacent.splitFaces, 0);
  assert.equal(adjacent.insertedVertices, 0);
  assert.equal(adjacent.mesh.faceCount, grid.faceCount);
});

test('knifeCut honors through: false, close: true, and multi-segment polylines', () => {
  const boxMesh = meshFromGeometry(box(0, 1));
  const boxWithFaces = createMeshData({
    positions: boxMesh.positions,
    faceOffsets: boxMesh.faceOffsets,
    cornerVertices: boxMesh.cornerVertices,
  });

  const linePath = [[-0.8, 0, 2], [0.8, 0, 2]];
  const frontOnly = knifeCut(boxWithFaces, {
    path: linePath,
    direction: [0, 0, -1],
    through: false,
    name: 'front',
  });
  const throughBoth = knifeCut(boxWithFaces, {
    path: linePath,
    direction: [0, 0, -1],
    through: true,
    name: 'all',
  });
  assert.ok(frontOnly.cutFaces > 0);
  assert.ok(throughBoth.cutFaces > frontOnly.cutFaces);

  const frontQuad = createMeshData({
    positions: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
    faceOffsets: new Uint32Array([0, 4]),
    cornerVertices: new Uint32Array([0, 1, 2, 3]),
  });
  const closedCut = knifeCut(frontQuad, {
    path: [[-1.2, -0.4, 2], [1.2, -0.4, 2], [0, 1.2, 2]],
    direction: [0, 0, -1],
    close: true,
    name: 'tri',
  });
  assert.ok(closedCut.cutFaces >= 1);
  assert.ok(closedCut.mesh.faceCount >= 3);

  const bendCut = knifeCut(frontQuad, {
    path: [[-1.2, -0.2, 2], [0, 0.3, 2], [1.2, -0.2, 2]],
    direction: [0, 0, -1],
    through: true,
    name: 'bend',
  });
  assert.ok(bendCut.cutFaces >= 1);
  assert.ok(bendCut.newVertices >= 1);
});

test('createAgentScene runs hard-surface edits and recalc_normals stack modifier end-to-end', () => {
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      {
        id: 'widget',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [
          { op: 'loop_cut', name: 'ring', edges: { along: [0, 1, 0] } },
          { op: 'slide', edges: { boundaryOf: { inside: { min: [-1, 0.01, -1], max: [1, 1, 1] } } }, factor: 0.2 },
          { op: 'mark_edge', edges: { all: true }, crease: 2.0 },
          { op: 'recalc_normals', inside: false },
        ],
        stack: [
          { op: 'recalc_normals', inside: false },
        ],
      },
    ],
    materials: [{ id: 'matte', color: [0.5, 0.5, 0.5] }],
    nodes: [{ id: 'hero', geometry: 'widget', material: 'matte' }],
  });
  const report = scene.inspectMeshes({ geometries: ['widget'] }).meshes[0];
  assert.equal(report.edits.length, 4);
  assert.equal(report.stack.length, 1);
});
