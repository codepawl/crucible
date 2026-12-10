import './support/load-agent-scene-modules.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createAgentMcpServer } from '../scripts/mcp-server.mjs';
import { createAgentScene, AGENT_SCENE_CAPABILITIES } from '../src/agent-scene.js';
import { icoSphere } from '../src/geometry.js';
import { applyMeshEdits, createMeshData, evaluateMeshStack, meshFromGeometry } from '../src/mesh.js';
import { relaxMesh, spaceLoops, MAX_RELAX_VERTICES } from '../src/mesh-relax.js';
import { signedVolume } from '../src/mesh-surface-distance.js';

function pseudoRandom(seed) {
  return Math.sin(seed * 12.9898) * 43758.5453 % 1;
}

function quadFaces(columns, rows, stride = columns + 1) {
  const faceOffsets = [0];
  const cornerVertices = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const corner = row * stride + column;
      cornerVertices.push(corner, corner + stride, corner + stride + 1, corner + 1);
      faceOffsets.push(cornerVertices.length);
    }
  }
  return { faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices) };
}

function jitteredPlane(size, jitter) {
  const positions = new Float32Array((size + 1) * (size + 1) * 3);
  for (let row = 0; row <= size; row++) {
    for (let column = 0; column <= size; column++) {
      const vertex = row * (size + 1) + column;
      const edge = row === 0 || column === 0 || row === size || column === size;
      positions[vertex * 3] = column / size + (edge ? 0 : jitter * pseudoRandom(vertex * 2 + 1) / size);
      positions[vertex * 3 + 2] = row / size + (edge ? 0 : jitter * pseudoRandom(vertex * 2 + 2) / size);
    }
  }
  return createMeshData({ positions, ...quadFaces(size, size) });
}

// An open tube whose rings sit at uneven heights; its columns are evenly spaced around.
function unevenTube(segments, heights) {
  const positions = new Float32Array(heights.length * segments * 3);
  heights.forEach((height, ring) => {
    for (let segment = 0; segment < segments; segment++) {
      const angle = (segment / segments) * Math.PI * 2;
      positions.set([Math.cos(angle), height, Math.sin(angle)], (ring * segments + segment) * 3);
    }
  });
  const faceOffsets = [0];
  const cornerVertices = [];
  for (let ring = 0; ring + 1 < heights.length; ring++) {
    for (let segment = 0; segment < segments; segment++) {
      const next = (segment + 1) % segments;
      cornerVertices.push(ring * segments + segment, (ring + 1) * segments + segment, (ring + 1) * segments + next, ring * segments + next);
      faceOffsets.push(cornerVertices.length);
    }
  }
  return createMeshData({ positions, faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices) });
}

function jitteredSphere() {
  const smooth = meshFromGeometry(icoSphere(3));
  const positions = Float32Array.from(smooth.positions);
  for (let vertex = 0; vertex < positions.length / 3; vertex++) {
    for (let axis = 0; axis < 3; axis++) positions[vertex * 3 + axis] += 0.04 * pseudoRandom(vertex * 3 + axis + 1);
    const length = Math.hypot(positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2]);
    for (let axis = 0; axis < 3; axis++) positions[vertex * 3 + axis] /= length;
  }
  return createMeshData({ positions, faceOffsets: smooth.faceOffsets, cornerVertices: smooth.cornerVertices });
}

function edgeLengthSpread(mesh) {
  const lengths = [];
  for (let edge = 0; edge < mesh.edgeCount; edge++) {
    const [first, second] = [mesh.edgeVertices[edge * 2] * 3, mesh.edgeVertices[edge * 2 + 1] * 3];
    lengths.push(Math.hypot(...[0, 1, 2].map(axis => mesh.positions[first + axis] - mesh.positions[second + axis])));
  }
  const mean = lengths.reduce((sum, length) => sum + length, 0) / lengths.length;
  return Math.sqrt(lengths.reduce((sum, length) => sum + (length - mean) ** 2, 0) / lengths.length) / mean;
}

function sameTopology(before, after) {
  assert.deepEqual(Buffer.from(after.faceOffsets.buffer), Buffer.from(before.faceOffsets.buffer));
  assert.deepEqual(Buffer.from(after.cornerVertices.buffer), Buffer.from(before.cornerVertices.buffer));
  assert.equal(after.vertexCount, before.vertexCount);
  assert.deepEqual(after.attributes, before.attributes);
}

test('relax evens a jittered plane and holds its boundary', () => {
  const source = jitteredPlane(12, 0.7);
  const { mesh, result } = relaxMesh(source, { iterations: 30 });
  assert.ok(edgeLengthSpread(mesh) < edgeLengthSpread(source) / 2, `${edgeLengthSpread(source)} to ${edgeLengthSpread(mesh)}`);
  const side = 13;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const row = Math.floor(vertex / side);
    const column = vertex % side;
    if (row > 0 && column > 0 && row < 12 && column < 12) {
      assert.ok(Math.abs(mesh.positions[vertex * 3 + 1]) < 1e-6, 'stays on the plane');
    } else {
      assert.deepEqual([...mesh.positions.slice(vertex * 3, vertex * 3 + 3)], [...source.positions.slice(vertex * 3, vertex * 3 + 3)]);
    }
  }
  sameTopology(source, mesh);
  assert.ok(result.movedVertices > 0 && result.movedVertices <= 121);
  assert.ok(result.largestMove > 0);
});

test('relax keeps a jittered sphere on its surface and its volume within 1 percent', () => {
  const source = jitteredSphere();
  const { mesh } = relaxMesh(source, { iterations: 20 });
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const radius = Math.hypot(mesh.positions[vertex * 3], mesh.positions[vertex * 3 + 1], mesh.positions[vertex * 3 + 2]);
    assert.ok(Math.abs(radius - 1) < 0.02, `vertex ${vertex} at radius ${radius}`);
  }
  assert.ok(Math.abs(signedVolume(mesh) / signedVolume(source) - 1) < 0.01);
  assert.ok(edgeLengthSpread(mesh) < edgeLengthSpread(source));
  sameTopology(source, mesh);
});

test('relax with keepBoundary false lets the boundary slide along the surface', () => {
  const source = jitteredPlane(6, 0);
  const squeezed = createMeshData({ positions: Float32Array.from(source.positions, (value, index) => (index % 3 === 0 ? value * value : value)), faceOffsets: source.faceOffsets, cornerVertices: source.cornerVertices });
  const held = relaxMesh(squeezed, { iterations: 5 });
  const loose = relaxMesh(squeezed, { iterations: 5, keepBoundary: false });
  assert.ok(loose.result.movedVertices > held.result.movedVertices);
});

test('space_loops gives equal spacing along every loop of an uneven tube', () => {
  const segments = 12;
  const source = unevenTube(segments, [0, 0.05, 0.1, 0.7, 0.75, 1]);
  const { mesh, result } = spaceLoops(source);
  for (let segment = 0; segment < segments; segment++) {
    const heights = [0, 1, 2, 3, 4, 5].map(ring => mesh.positions[(ring * segments + segment) * 3 + 1]);
    heights.slice(1).forEach((height, step) => assert.ok(Math.abs(height - heights[step] - 0.2) < 0.005, `column ${segment}: ${heights}`));
  }
  const ringGaps = [];
  for (let segment = 0; segment < segments; segment++) {
    const [first, second] = [segment, (segment + 1) % segments].map(vertex => vertex * 3 + 3 * segments * 2);
    ringGaps.push(Math.hypot(...[0, 2].map(axis => mesh.positions[first + axis] - mesh.positions[second + axis])));
  }
  assert.ok(Math.max(...ringGaps) - Math.min(...ringGaps) < 1e-3, ringGaps.join(" "));
  assert.deepEqual([...mesh.positions.slice(0, segments * 3)], [...source.positions.slice(0, segments * 3)], 'end rings stay');
  sameTopology(source, mesh);
  assert.ok(result.movedVertices > 0 && result.largestMove > 0.1);
});

test('relax and space_loops give the same bytes on every run', () => {
  const source = jitteredPlane(8, 0.6);
  assert.deepEqual(Buffer.from(relaxMesh(source, {}).mesh.positions.buffer), Buffer.from(relaxMesh(source, {}).mesh.positions.buffer));
  const tube = unevenTube(8, [0, 0.1, 0.8, 1]);
  assert.deepEqual(Buffer.from(spaceLoops(tube).mesh.positions.buffer), Buffer.from(spaceLoops(tube).mesh.positions.buffer));
});

test('space_loops on a mesh with no quad loops says to run retopo first', () => {
  assert.throws(() => spaceLoops(meshFromGeometry(icoSphere(2))), /no quad edge loop.*Run retopo first/);
});

test('relax and space_loops run as mesh edits and as stack nodes and refuse bad fields', () => {
  const source = jitteredPlane(8, 0.6);
  const relaxed = applyMeshEdits(source, [{ op: 'relax', iterations: 5 }]);
  assert.ok(relaxed.results[0].movedVertices > 0);
  assert.equal(evaluateMeshStack(source, [{ op: 'relax', iterations: 5 }]).mesh.positions.length, source.positions.length);
  const tube = unevenTube(8, [0, 0.1, 0.8, 1]);
  assert.ok(applyMeshEdits(tube, [{ op: 'space_loops', loops: 'all' }]).results[0].movedVertices > 0);
  assert.throws(() => applyMeshEdits(source, [{ op: 'relax', iterations: 0 }]), /iterations.*1 to 100/);
  assert.throws(() => applyMeshEdits(source, [{ op: 'relax', iterations: 101 }]), /iterations/);
  assert.throws(() => applyMeshEdits(source, [{ op: 'relax', strength: 2 }]), /strength/);
  assert.throws(() => applyMeshEdits(source, [{ op: 'relax', sharpAngle: 200 }]), /sharpAngle/);
  assert.throws(() => applyMeshEdits(source, [{ op: 'relax', keepBoundary: 'yes' }]), /keepBoundary.*true or false/);
  assert.throws(() => applyMeshEdits(tube, [{ op: 'space_loops', loops: 'some' }]), /loops.*"all"/);
});

test('relax refuses a mesh over the vertex ceiling and work over the budget', () => {
  const side = Math.ceil(Math.sqrt(MAX_RELAX_VERTICES)) + 1;
  const large = createMeshData({ positions: new Float32Array(side * side * 3), ...quadFaces(side - 1, side - 1) });
  assert.throws(() => relaxMesh(large, {}), /handles up to 100000 vertices.*decimate or retopo/);
  assert.throws(() => spaceLoops(large), /handles up to 100000 vertices/);
  assert.throws(() => relaxMesh(jitteredPlane(250, 0), { iterations: 100 }), /too much work.*fewer iterations/);
});

const SESSION_ID = '5b0e7c52-1f3a-4d9e-9a6b-3c8d2e4f6a10';

async function connectMeshTools(context) {
  let scene;
  const runtime = {
    async capabilities() { return { scene: AGENT_SCENE_CAPABILITIES, phase: 'idle', availableIn: 'test' }; },
    async create({ recipe }) {
      scene = createAgentScene(recipe);
      return { sessionId: SESSION_ID, revision: scene.revision, render: { backend: 'fake' } };
    },
    async editMesh({ expectedRevision, geometry, edits }) {
      scene.apply([{ type: 'edit-mesh', geometry, edits }], { expectedRevision });
      return { sessionId: SESSION_ID, revision: scene.revision, mesh: scene.inspectMeshes({ geometries: [geometry] }).meshes[0] };
    },
    async close() {},
    activeSessionId() { return scene ? SESSION_ID : null; },
  };
  const server = createAgentMcpServer(runtime);
  const client = new Client({ name: 'relax-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  context.after(async () => {
    await client.close();
    await server.close();
  });
  return client;
}

test('mesh_edit runs relax and space_loops and reports what moved', async context => {
  const client = await connectMeshTools(context);
  const bunched = [{ op: 'loop_cut', name: 'low', edges: { along: [1, 0, 0] }, factor: 0.15 }];
  const recipe = {
    format: 'crucible.scene', schemaVersion: 1,
    geometries: [{ id: 'm', type: 'mesh', base: { type: 'grid', segments: 6 }, edits: bunched }],
    materials: [{ id: 'blue', color: [0.1, 0.3, 0.8] }],
    nodes: [{ id: 'n', geometry: 'm', material: 'blue' }],
  };
  await client.callTool({ name: 'scene_create', arguments: { recipe } });
  for (const [expectedRevision, edit] of [[0, { op: 'relax', iterations: 20 }], [1, { op: 'space_loops' }]]) {
    const result = await client.callTool({ name: 'mesh_edit', arguments: { sessionId: SESSION_ID, expectedRevision, geometry: 'm', edits: [edit] } });
    assert.equal(result.isError, undefined, result.content?.[0]?.text);
    const report = result.structuredContent.mesh.edits.at(-1);
    assert.ok(report.movedVertices > 0, JSON.stringify(report));
    assert.ok(report.largestMove > 0 && report.largestMove < 1);
    assert.match(result.content[0].text, /movedVertices/);
  }
});

// A cube whose six faces are each a divisions by divisions grid, welded so the faces share their edge vertices.
function gridCube(divisions) {
  const positions = [];
  const vertexOfKey = new Map();
  const vertexAt = point => {
    const key = point.join(',');
    if (!vertexOfKey.has(key)) {
      vertexOfKey.set(key, positions.length / 3);
      positions.push(...point);
    }
    return vertexOfKey.get(key);
  };
  const faceOffsets = [0];
  const cornerVertices = [];
  for (let axis = 0; axis < 3; axis++) {
    for (const sign of [1, -1]) {
      const [first, second] = [(axis + 1) % 3, (axis + 2) % 3];
      const pointAt = (row, column) => {
        const point = [0, 0, 0];
        point[axis] = sign;
        point[first] = -1 + 2 * row / divisions;
        point[second] = -1 + 2 * column / divisions;
        return vertexAt(point);
      };
      for (let row = 0; row < divisions; row++) {
        for (let column = 0; column < divisions; column++) {
          const quad = [pointAt(row, column), pointAt(row + 1, column), pointAt(row + 1, column + 1), pointAt(row, column + 1)];
          cornerVertices.push(...(sign > 0 ? quad : quad.reverse()));
          faceOffsets.push(cornerVertices.length);
        }
      }
    }
  }
  return createMeshData({ positions: Float32Array.from(positions), faceOffsets: Uint32Array.from(faceOffsets), cornerVertices: Uint32Array.from(cornerVertices) });
}

function coordinatesAt(mesh, vertex) {
  return [...mesh.positions.slice(vertex * 3, vertex * 3 + 3)];
}

function facesTouched(coordinates, tolerance = 1e-6) {
  return coordinates.filter(value => Math.abs(Math.abs(value) - 1) < tolerance).length;
}

test('relax keeps the corners of a cube in place and every edge vertex on its edge', () => {
  const source = gridCube(6);
  const bunchedPositions = Float32Array.from(source.positions);
  for (let vertex = 0; vertex < source.vertexCount; vertex++) {
    const coordinates = coordinatesAt(source, vertex);
    if (facesTouched(coordinates) !== 2) continue;
    const along = coordinates.findIndex(value => Math.abs(value) < 1);
    bunchedPositions[vertex * 3 + along] *= 0.8;
  }
  const bunched = createMeshData({ positions: bunchedPositions, faceOffsets: source.faceOffsets, cornerVertices: source.cornerVertices });
  const { mesh } = relaxMesh(bunched, { iterations: 20 });
  let corners = 0;
  for (let vertex = 0; vertex < mesh.vertexCount; vertex++) {
    const before = coordinatesAt(bunched, vertex);
    const after = coordinatesAt(mesh, vertex);
    assert.ok(facesTouched(after) >= facesTouched(before), `vertex ${vertex} left its face or edge: ${after}`);
    if (facesTouched(before) === 3) {
      corners++;
      assert.deepEqual(after, before);
    }
  }
  assert.equal(corners, 8);
});

test('relax with sharpAngle 180 turns the sharp-edge hold off and lets cube edges round off', () => {
  const source = gridCube(6);
  const uneven = Float32Array.from(source.positions);
  for (let vertex = 0; vertex < source.vertexCount; vertex++) {
    const [x, , z] = coordinatesAt(source, vertex);
    const insideTopFace = facesTouched(coordinatesAt(source, vertex)) === 1 && Math.abs(z - 1) < 1e-6;
    if (insideTopFace && x > 0.3) uneven[vertex * 3] = 0.3 + (x - 0.3) * 0.5;
  }
  const bunched = createMeshData({ positions: uneven, faceOffsets: source.faceOffsets, cornerVertices: source.cornerVertices });
  const edgeVerticesOffTheirEdge = sharpAngle => {
    const { mesh } = relaxMesh(bunched, { iterations: 20, sharpAngle });
    let off = 0;
    for (let vertex = 0; vertex < source.vertexCount; vertex++) {
      if (facesTouched(coordinatesAt(source, vertex)) === 2 && facesTouched(coordinatesAt(mesh, vertex), 1e-5) < 2) off++;
    }
    return off;
  };
  assert.equal(edgeVerticesOffTheirEdge(30), 0);
  assert.ok(edgeVerticesOffTheirEdge(180) > 0);
});

// A tube with its seam column duplicated, as a UV seam makes it: columns 0 and `segments` share positions.
function seamTube(segments, heights) {
  const columns = segments + 1;
  const positions = new Float32Array(heights.length * columns * 3);
  heights.forEach((height, ring) => {
    for (let column = 0; column < columns; column++) {
      const angle = ((column % segments) / segments) * Math.PI * 2;
      positions.set([Math.cos(angle), height, Math.sin(angle)], (ring * columns + column) * 3);
    }
  });
  return createMeshData({ positions, ...quadFaces(segments, heights.length - 1) });
}

function seamGap(mesh, segments, ringCount) {
  const columns = segments + 1;
  let largest = 0;
  for (let ring = 0; ring < ringCount; ring++) {
    const [first, second] = [ring * columns, ring * columns + segments];
    largest = Math.max(largest, Math.hypot(...[0, 1, 2].map(axis => mesh.positions[first * 3 + axis] - mesh.positions[second * 3 + axis])));
  }
  return largest;
}

for (const keepBoundary of [true, false]) {
  test(`relax and space_loops keep a duplicated seam closed with keepBoundary ${keepBoundary} and still move it`, () => {
    const segments = 16;
    const heights = [0, 0.05, 0.1, 0.15, 0.7, 0.75, 0.8, 0.85, 0.9, 1];
    const source = seamTube(segments, heights);
    const seamHeight = mesh => mesh.positions[(3 * (segments + 1)) * 3 + 1];
    const relaxed = relaxMesh(source, { iterations: 20, keepBoundary });
    assert.equal(seamGap(relaxed.mesh, segments, heights.length), 0);
    assert.notEqual(seamHeight(relaxed.mesh), seamHeight(source), 'the seam is relaxed, not held as a border');
    const spaced = spaceLoops(source);
    assert.equal(seamGap(spaced.mesh, segments, heights.length), 0);
    assert.notEqual(seamHeight(spaced.mesh), seamHeight(source));
  });
}

test('space_loops spaces a loop that has two edges', () => {
  const grid = jitteredPlane(2, 0);
  const lopsided = Float32Array.from(grid.positions);
  lopsided[4 * 3] += 0.2;
  const { mesh } = spaceLoops(createMeshData({ positions: lopsided, faceOffsets: grid.faceOffsets, cornerVertices: grid.cornerVertices }));
  assert.ok(Math.abs(mesh.positions[4 * 3] - 0.5) < 1e-3);
});
