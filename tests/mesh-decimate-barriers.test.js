import assert from 'node:assert/strict';
import test from 'node:test';
import { runSceneGate } from '../packages/linter/index.mjs';
import { sphere } from '../src/geometry.js';
import { simplifyGeometry, simplifyGeometrySteps, setSimplifyAccelerator } from '../src/geometry-simplify.js';
import { applyMeshEdits, createMeshData, deriveEdges, evaluateMeshStack, lintMesh, meshFromGeometry } from '../src/mesh.js';
import { decimateMesh, setDecimateAccelerator } from '../src/mesh-decimate.js';
import { markEdges } from '../src/mesh-hard-surface.js';
import { MATERIAL_SLOT_ATTRIBUTE } from '../src/mesh-operations.js';
import { extractRender } from '../src/mesh-render.js';

function assertManifold(mesh, label) {
  const lint = lintMesh(mesh);
  const errors = lint.problems.filter(problem => problem.severity === 'error');
  assert.deepEqual(errors, [], `${label} lintMesh errors: ${JSON.stringify(errors)}`);
  const { geometry } = extractRender(mesh);
  const gate = runSceneGate({ parts: [{ name: label, geometry }] });
  const nonManifold = gate.findings.filter(finding => finding.code === 'NON_MANIFOLD');
  assert.deepEqual(nonManifold, [], `${label} runSceneGate NON_MANIFOLD: ${JSON.stringify(nonManifold)}`);
}

function buildSubdividedPatch(divisions = 8) {
  const stride = divisions + 1;
  const positions = [];
  for (let row = 0; row <= divisions; row++) {
    for (let column = 0; column <= divisions; column++) {
      const u = column / divisions;
      const v = row / divisions;
      const elevation = 0.25 * Math.sin(u * Math.PI) * Math.sin(v * Math.PI);
      positions.push(u * 2 - 1, elevation, v * 2 - 1);
    }
  }
  const corners = [];
  const offsets = [0];
  const materialSlots = [];
  const uvs = [];
  for (let row = 0; row < divisions; row++) {
    for (let column = 0; column < divisions; column++) {
      const topLeft = row * stride + column;
      const bottomLeft = (row + 1) * stride + column;
      corners.push(topLeft, bottomLeft, bottomLeft + 1, topLeft + 1);
      offsets.push(corners.length);
      const slot = column < divisions / 2 ? 0 : 1;
      materialSlots.push(slot);
      const uvOffset = slot === 1 ? 0.5 : 0;
      for (const vertex of [topLeft, bottomLeft, bottomLeft + 1, topLeft + 1]) {
        uvs.push(positions[vertex * 3] * 0.2 + 0.25 + uvOffset, positions[vertex * 3 + 2] * 0.2 + 0.5);
      }
    }
  }
  const faceOffsets = Uint32Array.from(offsets);
  const cornerVertices = Uint32Array.from(corners);
  const derived = deriveEdges(positions.length / 3, faceOffsets, cornerVertices);
  const seamData = new Uint8Array(derived.edgeCount);
  const sharpData = new Uint8Array(derived.edgeCount);
  for (let edge = 0; edge < derived.edgeCount; edge++) {
    const first = derived.edgeVertices[edge * 2];
    const second = derived.edgeVertices[edge * 2 + 1];
    if (Math.abs(positions[first * 3]) < 1e-5 && Math.abs(positions[second * 3]) < 1e-5) {
      seamData[edge] = 1;
      sharpData[edge] = 1;
    }
  }
  return createMeshData({
    positions: Float32Array.from(positions),
    faceOffsets,
    cornerVertices,
    edgeVertices: derived.edgeVertices,
    cornerEdges: derived.cornerEdges,
    attributes: {
      face: {
        [MATERIAL_SLOT_ATTRIBUTE]: { data: Uint8Array.from(materialSlots), size: 1 },
        'tag:half': { data: Uint8Array.from(materialSlots), size: 1 },
      },
      corner: {
        uv: { data: Float32Array.from(uvs), size: 2 },
      },
      edge: {
        seam: { data: seamData, size: 1 },
        sharp: { data: sharpData, size: 1 },
      },
    },
  });
}

test('decimateMesh collapse validates delimit/angleLimit/allBoundaries and preserves backward-compatible accelerator args', () => {
  const patch = buildSubdividedPatch(6);
  assert.throws(() => decimateMesh(patch, { ratio: 0.5, delimit: 'uv' }), /array/);
  assert.throws(() => decimateMesh(patch, { ratio: 0.5, delimit: ['bogus'] }), /unknown delimiter/);
  assert.throws(() => decimateMesh(patch, { ratio: 0.5, angleLimit: -1 }), /angleLimit/);
  assert.throws(() => decimateMesh(patch, { ratio: 0.5, allBoundaries: 'yes' }), /allBoundaries/);

  let seenRatio = null;
  let seenOptions = null;
  setDecimateAccelerator((mesh, ratio, options) => {
    seenRatio = ratio;
    seenOptions = options;
    return { mesh, triangles: { before: mesh.faceCount, after: mesh.faceCount }, reachedTarget: true };
  });
  try {
    decimateMesh(patch, { ratio: 0.4, delimit: ['material', 'uv'], angleLimit: 25, allBoundaries: true });
    assert.equal(seenRatio, 0.4);
    assert.deepEqual(seenOptions.delimit, ['material', 'uv']);
    assert.equal(seenOptions.angleLimit, 25);
    assert.equal(seenOptions.allBoundaries, true);
  } finally {
    setDecimateAccelerator(null);
  }
});

test('decimateMesh collapse with delimit preserves material_slot, corner.uv, edge.seam, edge.sharp, tags and manifoldness', () => {
  const patch = buildSubdividedPatch(8);
  const reduced = decimateMesh(patch, {
    ratio: 0.4,
    delimit: ['material', 'seam', 'sharp', 'uv', 'normal'],
    angleLimit: 30,
  });

  assert.ok(reduced.mesh.faceCount < patch.faceCount);
  assertManifold(reduced.mesh, 'decimate-barriers');

  const slots = reduced.mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE]?.data;
  assert.ok(slots, 'material_slot preserved');
  assert.ok(slots.includes(0) && slots.includes(1), 'both material slots survive');

  const tags = reduced.mesh.attributes.face['tag:half']?.data;
  assert.ok(tags && tags.includes(0) && tags.includes(1), 'face tags preserved');

  const uvs = reduced.mesh.attributes.corner.uv?.data;
  assert.ok(uvs && uvs.length === reduced.mesh.cornerCount * 2, 'corner.uv preserved');

  const seamData = reduced.mesh.attributes.edge.seam?.data;
  const sharpData = reduced.mesh.attributes.edge.sharp?.data;
  assert.ok(seamData && seamData.some(flag => flag === 1), 'edge.seam preserved');
  assert.ok(sharpData && sharpData.some(flag => flag === 1), 'edge.sharp preserved');

  // Verify material boundary stays along x = 0.
  for (let face = 0; face < reduced.mesh.faceCount; face++) {
    let meanX = 0;
    const start = reduced.mesh.faceOffsets[face];
    const end = reduced.mesh.faceOffsets[face + 1];
    for (let corner = start; corner < end; corner++) {
      meanX += reduced.mesh.positions[reduced.mesh.cornerVertices[corner] * 3];
    }
    meanX /= end - start;
    if (slots[face] === 0) assert.ok(meanX <= 1e-4, `slot 0 face crossed x=0 (${meanX})`);
    if (slots[face] === 1) assert.ok(meanX >= -1e-4, `slot 1 face crossed x=0 (${meanX})`);
  }

  // Verify recipe edit & stack support collapse delimit options.
  const edited = applyMeshEdits(patch, [{ op: 'decimate', ratio: 0.5, delimit: ['material', 'uv'], angleLimit: 25 }]);
  assert.ok(edited.mesh.attributes.face[MATERIAL_SLOT_ATTRIBUTE]);
  const stacked = evaluateMeshStack(patch, [{ op: 'decimate', ratio: 0.5, delimit: ['seam'] }]);
  assert.ok(stacked.mesh.attributes.edge.seam);
});

test('setSimplifyAccelerator delegates simplifyGeometry and keep path preserves PER_VERTEX_ATTRIBUTES bit-for-bit', () => {
  assert.throws(() => setSimplifyAccelerator('nope'), TypeError);

  const ball = sphere(24, 16);
  const vertexCount = ball.positions.length / 3;
  const geometry = {
    ...ball,
    lightUvs: Float32Array.from({ length: vertexCount * 2 }, (_, index) => (index % 17) / 17),
    colors: Float32Array.from({ length: vertexCount * 3 }, (_, index) => (index % 11) / 11),
    skyVisibility: Float32Array.from({ length: vertexCount }, (_, index) => (index % 7) / 7),
    tangents: Float32Array.from({ length: vertexCount * 4 }, (_, index) => (index % 4 === 3 ? 1 : 0)),
  };

  const levels = simplifyGeometry(geometry, { ratios: [0.5, 0.25], blendSeams: 'never' });
  assert.equal(levels.length, 2);
  const sourceAttributeSet = new Set();
  for (let vertex = 0; vertex < vertexCount; vertex++) {
    sourceAttributeSet.add([
      ...geometry.positions.subarray(vertex * 3, vertex * 3 + 3),
      ...geometry.normals.subarray(vertex * 3, vertex * 3 + 3),
      ...geometry.uvs.subarray(vertex * 2, vertex * 2 + 2),
      ...geometry.lightUvs.subarray(vertex * 2, vertex * 2 + 2),
      ...geometry.colors.subarray(vertex * 3, vertex * 3 + 3),
      geometry.skyVisibility[vertex],
      ...geometry.tangents.subarray(vertex * 4, vertex * 4 + 4),
    ].join('|'));
  }
  for (const level of levels) {
    assert.equal(level.path, 'keep');
    const outCount = level.geometry.positions.length / 3;
    for (let vertex = 0; vertex < outCount; vertex++) {
      const signature = [
        ...level.geometry.positions.subarray(vertex * 3, vertex * 3 + 3),
        ...level.geometry.normals.subarray(vertex * 3, vertex * 3 + 3),
        ...level.geometry.uvs.subarray(vertex * 2, vertex * 2 + 2),
        ...level.geometry.lightUvs.subarray(vertex * 2, vertex * 2 + 2),
        ...level.geometry.colors.subarray(vertex * 3, vertex * 3 + 3),
        level.geometry.skyVisibility[vertex],
        ...level.geometry.tangents.subarray(vertex * 4, vertex * 4 + 4),
      ].join('|');
      assert.ok(sourceAttributeSet.has(signature));
    }
  }

  let delegatedCount = 0;
  setSimplifyAccelerator((input, options) => {
    delegatedCount++;
    assert.deepEqual(options, { ratios: [0.5], blendSeams: 'auto' });
    return [{ ratio: 0.5, target: 10, triangles: 10, error: 0.01, path: 'keep', geometry: input }];
  });
  try {
    const stepped = simplifyGeometrySteps(geometry, { ratios: [0.5] });
    const firstStep = stepped.next();
    assert.equal(firstStep.done, true);
    assert.equal(firstStep.value[0].triangles, 10);
    assert.equal(delegatedCount, 1);
  } finally {
    setSimplifyAccelerator(null);
  }
});
