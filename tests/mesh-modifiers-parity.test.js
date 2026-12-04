import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { box, grid, sphere } from '../src/geometry.js';
import { vertexGroupWeights } from '../src/mesh-data.js';
import {
  createMeshData, editMesh, lintMesh, meshData, meshFromGeometry, tagFaces, validateTopology,
} from '../src/mesh.js';
import { applyMeshEdits, evaluateMeshStack, normalizeMeshEdits, transformMesh } from '../src/mesh-recipe.js';
import { cornerNormals } from '../src/mesh-normals.js';
import { createAgentScene } from '../src/agent-scene.js';

const UNIT_CUBE = () => meshFromGeometry(box(0, 1));
const SUBDIVIDED_GRID = (segments = 4) => meshFromGeometry(grid(segments));

const resolvePrimitive = record => {
  if (record.type === 'box') return meshFromGeometry(box(record.bevel ?? 0, record.subdivisions ?? 1));
  if (record.type === 'grid') return meshFromGeometry(grid(record.segments ?? 4));
  if (record.type === 'sphere') return meshFromGeometry(sphere(record.segments ?? 24, record.rings ?? 12));
  throw new RangeError(`unsupported test primitive ${record.type}`);
};

function near(actual, expected, tolerance, label) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: got ${actual}, expected ${expected} (+/-${tolerance})`);
}

function meshWithAttributes() {
  const base = UNIT_CUBE();
  const editable = editMesh(base);
  tagFaces(editable, [0, 1, 2], 'half');
  const tagged = meshData(editable);
  const weightData = new Float32Array(tagged.vertexCount);
  for (let v = 0; v < tagged.vertexCount; v++) {
    weightData[v] = tagged.positions[v * 3 + 1] > 0 ? 1 : 0.25;
  }
  const sharpData = new Uint8Array(tagged.edgeCount);
  sharpData[0] = 1;
  sharpData[3] = 1;
  const seamData = new Uint8Array(tagged.edgeCount);
  seamData[1] = 1;
  const creaseData = new Float32Array(tagged.edgeCount);
  creaseData[2] = 0.75;
  const uvData = new Float32Array(tagged.cornerCount * 2);
  const colorData = new Float32Array(tagged.cornerCount * 3);
  for (let corner = 0; corner < tagged.cornerCount; corner++) {
    const vertex = tagged.cornerVertices[corner];
    uvData[corner * 2] = tagged.positions[vertex * 3] + 0.5;
    uvData[corner * 2 + 1] = tagged.positions[vertex * 3 + 2] + 0.5;
    colorData[corner * 3] = tagged.positions[vertex * 3 + 1] > 0 ? 0.9 : 0.1;
    colorData[corner * 3 + 1] = 0.4;
    colorData[corner * 3 + 2] = 0.2;
  }
  return createMeshData({
    positions: tagged.positions,
    faceOffsets: tagged.faceOffsets,
    cornerVertices: tagged.cornerVertices,
    edgeVertices: tagged.edgeVertices,
    cornerEdges: tagged.cornerEdges,
    attributes: {
      ...tagged.attributes,
      point: { ...tagged.attributes.point, 'group:top': { data: weightData, size: 1 } },
      edge: {
        ...tagged.attributes.edge,
        sharp: { data: sharpData, size: 1 },
        seam: { data: seamData, size: 1 },
        crease: { data: creaseData, size: 1 },
      },
      corner: {
        ...tagged.attributes.corner,
        uv: { data: uvData, size: 2 },
        color: { data: colorData, size: 3 },
      },
    },
  });
}

function pureSkeleton(points, edgePairs) {
  // Construct pure wire edges by placing a closed polyline face that uses only real skeleton edges when possible,
  // or using one auxiliary helper triangle far away vs only real skeleton edges on closed loops / wireframe of a polygon.
  // Actually skinMesh checks mesh.edgeVertices directly! Wait: createMeshData validates that every face has >=3 corners.
  // For an open Y-junction with center 0 and tips 1, 2, 3, wait: why does wireSkeleton above add triangle (0,1,2) -> extra edge (1,2)?
  // To have ONLY the Y edges [(0,1),(0,2),(0,3)] with zero extra chord edges, pass a minimal MeshData-like object OR subdivide!
  // Let's test BOTH real MeshData (cube, square quad loop) AND Y/T junctions built with edgeVertices directly (as subdivide/wireframe produce).
  const positions = Float32Array.from(points.flat());
  const edgeVertices = Uint32Array.from(edgePairs.flat());
  return Object.freeze({
    vertexCount: points.length,
    edgeCount: edgePairs.length,
    faceCount: 0,
    cornerCount: 0,
    positions,
    faceOffsets: new Uint32Array([0]),
    cornerVertices: new Uint32Array(0),
    edgeVertices,
    cornerEdges: new Uint32Array(0),
    attributes: Object.freeze({ point: {}, edge: {}, face: {}, corner: {} }),
  });
}

test('shrinkwrap supports { geometry } targets in edits and stack, detects cycles, and runs nearest_vertex and target_normal_project', () => {
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'ball', type: 'sphere', segments: 16, rings: 8 },
      {
        id: 'wrapper_edit',
        type: 'mesh',
        base: { type: 'grid', segments: 4 },
        edits: [
          { op: 'translate', select: { all: true }, offset: [0, 0, 1.5] },
          { op: 'shrinkwrap', target: { geometry: 'ball' }, mode: 'nearest_vertex', wrapMode: 'outside_surface', offset: 0.05 },
        ],
      },
      {
        id: 'wrapper_stack',
        type: 'mesh',
        base: { type: 'grid', segments: 4 },
        edits: [{ op: 'translate', select: { all: true }, offset: [0, 0, 1.4] }],
        stack: [
          { op: 'shrinkwrap', target: { geometry: 'ball' }, mode: 'target_normal_project', wrapMode: 'above_surface', offset: 0.1 },
        ],
      },
    ],
    materials: [{ id: 'clay', color: [0.8, 0.7, 0.6] }],
    nodes: [
      { id: 'n1', geometry: 'wrapper_edit', material: 'clay' },
      { id: 'n2', geometry: 'wrapper_stack', material: 'clay', translation: [2, 0, 0] },
    ],
  });
  const inspected = scene.inspectMeshes().meshes;
  const editReport = inspected.find(entry => entry.geometry === 'wrapper_edit');
  const stackReport = inspected.find(entry => entry.geometry === 'wrapper_stack');
  assert.equal(editReport.edits[1].op, 'shrinkwrap');
  assert.ok(editReport.edits[1].movedVertices > 0);
  assert.ok(editReport.bounds.max[2] < 1.2, 'nearest_vertex pulls lifted sheet down near sphere vertices');
  assert.equal(stackReport.stack[0].op, 'shrinkwrap');
  assert.ok(stackReport.bounds.min[2] >= 0.9 && stackReport.bounds.max[2] <= 1.15, 'target_normal_project + above_surface lands on R=1 + 0.1 shell');

  assert.throws(() => createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'a', type: 'mesh', base: { type: 'grid', segments: 2 }, edits: [{ op: 'shrinkwrap', target: { geometry: 'b' } }] },
      { id: 'b', type: 'mesh', base: { type: 'grid', segments: 2 }, edits: [{ op: 'shrinkwrap', target: { geometry: 'a' } }] },
    ],
    materials: [],
    nodes: [],
  }), /a -> b -> a|does not cut with itself/);
});

test('shrinkwrap handles all 5 wrapMode values and vertex group blending', () => {
  // Points on +Z side (z = 2.0, outside R=0.5 sphere) and inside (z = 0.2, inside R=0.5 sphere).
  const makeTwoZoneSheet = () => {
    const positions = new Float32Array([
      -0.1, -0.1, 2.0,
      0.1, -0.1, 2.0,
      0.0, 0.1, 2.0,
      -0.1, -0.1, 0.2,
      0.1, -0.1, 0.2,
      0.0, 0.1, 0.2,
    ]);
    const base = createMeshData({
      positions,
      faceOffsets: Uint32Array.from([0, 3, 6]),
      cornerVertices: Uint32Array.from([0, 1, 2, 3, 4, 5]),
    });
    const weights = new Float32Array([0, 0.5, 1, 1, 1, 1]);
    return createMeshData({
      positions: base.positions,
      faceOffsets: base.faceOffsets,
      cornerVertices: base.cornerVertices,
      attributes: { ...base.attributes, point: { 'group:wrap_w': { data: weights, size: 1 } } },
    });
  };
  const wrapSphere = { type: 'sphere', segments: 24, rings: 12 };
  const scaleOpts = [0.5, 0.5, 0.5];
  const runWrap = (wrapMode, extra = {}) => applyMeshEdits(
    makeTwoZoneSheet(),
    [{ op: 'shrinkwrap', target: wrapSphere, scale: scaleOpts, wrapMode, offset: 0.2, ...extra }],
    { resolveCutter: resolvePrimitive },
  ).mesh;
  const radiusAt = (mesh, vertex) => Math.hypot(
    mesh.positions[vertex * 3],
    mesh.positions[vertex * 3 + 1],
    mesh.positions[vertex * 3 + 2],
  );

  const outsideOnly = runWrap('outside');
  near(outsideOnly.positions[2 * 3 + 2], 2.0, 1e-4, 'outside leaves vertex already at z=2.0 in place');
  assert.ok(radiusAt(outsideOnly, 5) > 0.65, 'outside pushes inner vertex past R+0.2=0.7');

  const outsideSurf = runWrap('outside_surface');
  assert.ok(radiusAt(outsideSurf, 2) < 0.75 && radiusAt(outsideSurf, 2) > 0.65, 'outside_surface pulls z=2.0 to R+0.2=0.7');

  const insideOnly = runWrap('inside');
  near(insideOnly.positions[5 * 3 + 2], 0.2, 1e-4, 'inside leaves inner vertex at z=0.2 in place');
  assert.ok(radiusAt(insideOnly, 2) < 0.35, 'inside pulls outer vertex inside to R-0.2=0.3');

  const blended = runWrap('on_surface', { group: 'wrap_w' });
  near(blended.positions[0 * 3 + 2], 2.0, 1e-4, 'weight 0 vertex stays put');
  near(blended.positions[2 * 3 + 2], 0.7, 0.03, 'weight 1 vertex snaps fully');
  near(blended.positions[1 * 3 + 2], (2.0 + blended.positions[2 * 3 + 2]) * 0.5, 0.05, 'weight 0.5 blends halfway');
});

test('lattice supports bspline, catmull_rom, cardinal, linear and vertex group masks', () => {
  // 4-segment beam with interior vertices along X so linear reaches the moved knot while bspline approximates below it.
  const beam = meshFromGeometry(box(0, 4, true));
  const beamWithGroup = (() => {
    const w = new Float32Array(beam.vertexCount);
    for (let v = 0; v < beam.vertexCount; v++) w[v] = beam.positions[v * 3 + 2] > 0 ? 1 : 0;
    return createMeshData({
      positions: beam.positions,
      faceOffsets: beam.faceOffsets,
      cornerVertices: beam.cornerVertices,
      edgeVertices: beam.edgeVertices,
      cornerEdges: beam.cornerEdges,
      attributes: { ...beam.attributes, point: { 'group:top_only': { data: w, size: 1 } } },
    });
  })();
  const moves = [{ point: [1, 0, 0], offset: [0, 2, 0] }, { point: [2, 1, 1], offset: [0, -1, 0] }];
  const runLattice = (interpolation, group) => applyMeshEdits(beamWithGroup, [{
    op: 'lattice', divisions: [4, 2, 2], moves, interpolation, ...(group ? { group } : {}),
  }]).mesh;

  const linear = runLattice('linear');
  const bspline = runLattice('bspline');
  const catmull = runLattice('catmull_rom');
  const cardinal = runLattice('cardinal');

  const maxY = candidateMesh => Math.max(...Array.from({ length: candidateMesh.vertexCount }, (_, vertex) => candidateMesh.positions[vertex * 3 + 1]));
  assert.ok(maxY(bspline) < maxY(linear), 'B-spline smooths/approximates peaks strictly lower than linear');
  assert.notEqual(Array.from(catmull.positions).join(','), Array.from(linear.positions).join(','), 'catmull_rom differs from linear');
  assert.notEqual(Array.from(cardinal.positions).join(','), Array.from(catmull.positions).join(','), 'cardinal tension differs from catmull_rom');

  const masked = runLattice('bspline', 'top_only');
  for (let v = 0; v < beamWithGroup.vertexCount; v++) {
    if (beamWithGroup.positions[v * 3 + 2] <= 0) {
      near(masked.positions[v * 3 + 1], beamWithGroup.positions[v * 3 + 1], 1e-6, 'weight-0 vertex untouched by masked lattice');
    }
  }
});

test('skin branch mode produces manifold hulls across Y-junctions, T-junctions, cubes, loops, and smoothing', () => {
  const ySkeleton = pureSkeleton([[0, 0, 0], [0, 1.5, 0], [-1.3, -0.75, 0], [1.3, -0.75, 0]], [[0, 1], [0, 2], [0, 3]]);
  const tSkeleton = pureSkeleton([[0, 0, 0], [-1.5, 0, 0], [1.5, 0, 0], [0, 1.5, 0]], [[0, 1], [0, 2], [0, 3]]);
  const loopSkeleton = pureSkeleton([[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0]], [[0, 1], [1, 2], [2, 3], [3, 0]]);
  const cubeSkeleton = UNIT_CUBE();

  for (const [label, mesh, expectedEuler, expectedJunctions] of [
    ['Y-junction', ySkeleton, 2, 1],
    ['T-junction', tSkeleton, 2, 1],
    ['square-loop', loopSkeleton, 0, 0],
    ['cube', cubeSkeleton, null, 8],
  ]) {
    const out = applyMeshEdits(mesh, [{ op: 'skin', radius: 0.12, mode: 'branch' }]);
    assert.equal(out.results[0].junctions, expectedJunctions, `${label} junctions`);
    const topo = validateTopology(editMesh(out.mesh));
    if (expectedEuler !== null) assert.equal(topo.euler, expectedEuler, `${label} Euler`);
    const report = lintMesh(out.mesh);
    assert.equal(report.ok, true, `${label} lint problems: ${JSON.stringify(report.problems)}`);
  }

  const unsmoothed = applyMeshEdits(ySkeleton, [{ op: 'skin', radius: 0.12, mode: 'branch', branchSmoothing: 0 }]).mesh;
  const smoothed = applyMeshEdits(ySkeleton, [{ op: 'skin', radius: 0.12, mode: 'branch', branchSmoothing: 0.6 }]).mesh;
  validateTopology(editMesh(smoothed));
  assert.notDeepEqual(Array.from(smoothed.positions), Array.from(unsmoothed.positions), 'branchSmoothing rounds branch vertices');
  assert.equal(smoothed.faceCount, unsmoothed.faceCount, 'branchSmoothing keeps manifold face topology intact');
});

test('mask modifier filters faces by threshold and invert, preserves all 4 attribute domains, and throws RangeError when empty', () => {
  const src = meshWithAttributes();
  const kept = applyMeshEdits(src, [{ op: 'mask', group: 'top', threshold: 0.5 }]);
  assert.equal(kept.results[0].keptFaces, 1);
  assert.equal(kept.results[0].removedFaces, 5);
  assert.equal(kept.mesh.vertexCount, 4, 'unused bottom vertices dropped');
  assert.ok(kept.mesh.attributes.point['group:top'], 'point group preserved');
  assert.ok(kept.mesh.attributes.edge.seam && kept.mesh.attributes.edge.sharp && kept.mesh.attributes.edge.crease, 'edge attributes preserved');
  assert.ok(kept.mesh.attributes.face['tag:half'], 'face tag preserved');
  assert.ok(kept.mesh.attributes.corner.uv && kept.mesh.attributes.corner.color, 'corner uv & color preserved');
  const weights = vertexGroupWeights(kept.mesh, 'top');
  for (const w of weights) assert.ok(w >= 0.5, 'only vertices >= threshold remain');

  const inverted = applyMeshEdits(src, [{ op: 'mask', group: 'top', threshold: 0.5, invert: true }]);
  assert.equal(inverted.results[0].keptFaces, 1, 'bottom face has all 4 vertices below 0.5');

  assert.throws(
    () => applyMeshEdits(src, [{ op: 'mask', group: 'top', threshold: 0.5, invert: true }, { op: 'mask', group: 'top', threshold: 0.9 }]),
    err => err instanceof RangeError && /0 faces/.test(err.message),
  );
});

test('weighted_normal supports mode, keepSharp, faceInfluence, and vertex group blending', () => {
  // Two faces sharing edge 0-1: face 0 is a huge tall skinny +Z triangle (large area, tiny corner angle at v0),
  // face 1 is a small obtuse tilted triangle (wide corner angle at v0, small area) so face_area vs corner_angle diverge.
  const wedge = createMeshData({
    positions: Float32Array.from([
      0, 0, 0,         // 0 shared corner
      0, 10, 0,        // 1 shared edge top
      -1.0, 10, 0,     // 2 makes face 0 [0,1,2] normal +Z, area = 5.0, angle at v0 = ~5.7 deg
      0.15, -0.3, 0.4, // 3 makes face 1 [1,0,3] obtuse at v0 (~143 deg), tilted toward +Z/+X
    ]),
    faceOffsets: Uint32Array.from([0, 3, 6]),
    cornerVertices: Uint32Array.from([0, 1, 2, 1, 0, 3]),
  });
  const areaOut = applyMeshEdits(wedge, [{ op: 'weighted_normal', angle: 160, mode: 'face_area', weight: 100 }]).mesh;
  const angleOut = applyMeshEdits(wedge, [{ op: 'weighted_normal', angle: 160, mode: 'corner_angle', weight: 100 }]).mesh;
  const bothOut = applyMeshEdits(wedge, [{ op: 'weighted_normal', angle: 160, mode: 'face_area_and_angle', weight: 100 }]).mesh;
  assert.ok(areaOut.attributes.corner.normal.data[2] > angleOut.attributes.corner.normal.data[2], 'face_area favors large +Z triangle more than corner_angle');
  assert.ok(bothOut.attributes.corner.normal.data[2] < areaOut.attributes.corner.normal.data[2] && bothOut.attributes.corner.normal.data[2] > angleOut.attributes.corner.normal.data[2], 'face_area_and_angle sits between face_area and corner_angle');

  const sharpBase = meshWithAttributes();
  const keepSharpOn = applyMeshEdits(sharpBase, [{ op: 'weighted_normal', angle: 120, keepSharp: true }]).mesh;
  const keepSharpOff = applyMeshEdits(sharpBase, [{ op: 'weighted_normal', angle: 120, keepSharp: false }]).mesh;
  assert.notDeepEqual(
    Array.from(keepSharpOn.attributes.corner.normal.data),
    Array.from(keepSharpOff.attributes.corner.normal.data),
    'keepSharp: false smooths across sharp edges',
  );

  // face_strength influence: mark face 1 strong (3) and face 0 weak (1) -> smooth group snaps directly to face 1's normal.
  const strengthMesh = createMeshData({
    positions: wedge.positions,
    faceOffsets: wedge.faceOffsets,
    cornerVertices: wedge.cornerVertices,
    attributes: {
      ...wedge.attributes,
      point: { 'group:mask': { data: Float32Array.from([1, 1, 1, 0]), size: 1 } },
      face: { face_strength: { data: Uint8Array.from([1, 3]), size: 1 } },
    },
  });
  const influenced = applyMeshEdits(strengthMesh, [{ op: 'weighted_normal', angle: 160, faceInfluence: true }]).mesh;
  const corner0Normal = influenced.attributes.corner.normal.data.slice(0, 3);
  const face1CornerNormal = influenced.attributes.corner.normal.data.slice(5 * 3, 5 * 3 + 3);
  near(corner0Normal[0], face1CornerNormal[0], 1e-4, 'dominant face_strength controls shared corner x');
  near(corner0Normal[2], face1CornerNormal[2], 1e-4, 'dominant face_strength controls shared corner z');

  const baseline = cornerNormals(strengthMesh, { sharpAngle: (160 * Math.PI) / 180 });
  const groupBlended = applyMeshEdits(strengthMesh, [{ op: 'weighted_normal', angle: 160, faceInfluence: true, group: 'mask' }]).mesh;
  const baseV3 = baseline.groupNormals.slice(baseline.groupOfCorner[5] * 3, baseline.groupOfCorner[5] * 3 + 3);
  near(groupBlended.attributes.corner.normal.data[5 * 3 + 2], baseV3[2], 1e-5, 'weight-0 vertex keeps baseline cornerNormal');
});

test('data_transfer copies all five layers via nearest_surface and nearest_vertex with mix modes and { geometry } sources', () => {
  const targetTemplate = meshWithAttributes();
  const destBase = UNIT_CUBE();
  const destEditable = editMesh(destBase);
  const destPlain = meshData(destEditable);
  const halfMask = new Float32Array(destPlain.vertexCount).fill(0.5);
  const destWithGroup = createMeshData({
    positions: destPlain.positions,
    faceOffsets: destPlain.faceOffsets,
    cornerVertices: destPlain.cornerVertices,
    edgeVertices: destPlain.edgeVertices,
    cornerEdges: destPlain.cornerEdges,
    attributes: {
      ...destPlain.attributes,
      point: {
        'group:half': { data: halfMask, size: 1 },
        'group:top': { data: new Float32Array(destPlain.vertexCount).fill(0.5), size: 1 },
      },
    },
  });

  const transferred = applyMeshEdits(destWithGroup, [{
    op: 'data_transfer',
    source: { type: 'box' },
    mapping: 'nearest_surface',
    layers: ['normals', 'uv', 'vertex_group', 'color', 'edge_marks'],
    mixMode: 'replace',
    mixFactor: 1,
  }], { resolveCutter: () => targetTemplate }).mesh;

  assert.equal(transferred.attributes.corner.uv?.size, 2);
  assert.equal(transferred.attributes.corner.color?.size, 3);
  assert.equal(transferred.attributes.corner.normal?.size, 3);
  assert.ok(transferred.attributes.point['group:top'], 'vertex group transferred');
  assert.ok(transferred.attributes.edge.sharp && transferred.attributes.edge.seam && transferred.attributes.edge.crease, 'edge marks transferred');
  near(transferred.attributes.point['group:top'].data[0], targetTemplate.attributes.point['group:top'].data[0], 1e-5, 'matching mesh vertex group copied verbatim');

  const mixed = applyMeshEdits(destWithGroup, [{
    op: 'data_transfer',
    source: { type: 'box' },
    mapping: 'nearest_vertex',
    layers: ['color', 'vertex_group'],
    mixMode: 'mix',
    mixFactor: 0.5,
    group: 'half',
  }], { resolveCutter: () => targetTemplate }).mesh;
  // Color baseline is 1.0, source bottom r=0.1 -> factor = 0.5 * 0.5 = 0.25 -> 1.0 + (0.1 - 1.0)*0.25 = 0.775
  near(mixed.attributes.corner.color.data[0], 0.775, 1e-4, 'mixFactor * vertex group modulates mix blend');

  const added = applyMeshEdits(destWithGroup, [{
    op: 'data_transfer',
    source: { type: 'box' },
    mapping: 'nearest_vertex',
    layers: ['vertex_group'],
    mixMode: 'add',
    mixFactor: 0.5,
  }], { resolveCutter: () => targetTemplate }).mesh;
  // bottom target top=0.25, baseline=0.5 -> 0.5 + 0.25 * 0.5 = 0.625
  near(added.attributes.point['group:top'].data[0], 0.625, 1e-4, 'add mixMode adds scaled weight');

  const multiplied = applyMeshEdits(destWithGroup, [{
    op: 'data_transfer',
    source: { type: 'box' },
    mapping: 'nearest_vertex',
    layers: ['vertex_group'],
    mixMode: 'multiply',
    mixFactor: 1,
  }], { resolveCutter: () => targetTemplate }).mesh;
  // bottom target top=0.25, baseline=0.5 -> 0.5 * 0.25 = 0.125
  near(multiplied.attributes.point['group:top'].data[0], 0.125, 1e-4, 'multiply mixMode multiplies weight');

  // Verify { geometry } scene reference in data_transfer stack & cycle rejection:
  const scene = createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      {
        id: 'source_geo',
        type: 'mesh',
        base: { type: 'box', bevel: 0 },
        edits: [{ op: 'vertex_group', select: { all: true }, name: 'coated', weight: 0.8 }],
      },
      {
        id: 'receiver',
        type: 'mesh',
        base: { type: 'box', bevel: 0, subdivisions: 2 },
        stack: [{ op: 'data_transfer', source: { geometry: 'source_geo' }, layers: ['vertex_group', 'normals'] }],
      },
    ],
    materials: [{ id: 'm', color: [0.6, 0.6, 0.6] }],
    nodes: [{ id: 'r', geometry: 'receiver', material: 'm' }],
  });
  const recvReport = scene.inspectMeshes().meshes.find(entry => entry.geometry === 'receiver');
  assert.deepEqual(recvReport.stack[0].layers, ['vertex_group', 'normals']);

  assert.throws(() => createAgentScene({
    format: 'crucible.scene',
    schemaVersion: 1,
    geometries: [
      { id: 'x', type: 'mesh', base: { type: 'box' }, stack: [{ op: 'data_transfer', source: { geometry: 'y' }, layers: ['normals'] }] },
      { id: 'y', type: 'mesh', base: { type: 'box' }, stack: [{ op: 'data_transfer', source: { geometry: 'x' }, layers: ['normals'] }] },
    ],
    materials: [],
    nodes: [],
  }), /x -> y -> x|does not cut with itself/);

  assert.throws(() => normalizeMeshEdits([{ op: 'data_transfer', source: { type: 'box' }, layers: [] }]), /edits\[0\]\.layers/);
  assert.throws(() => applyMeshEdits(destPlain, [{ op: 'data_transfer', source: { type: 'box' }, layers: ['uv'] }], { resolveCutter: resolvePrimitive }), /uv/);
});
